// Small data helpers for the accounting sync: links (ProTech OS ↔ QuickBooks ids) and records (queue + log).
import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { accountingLinks, accountingRecords, type AccountingLink, type AccountingRecord } from '@shared/schema';
import type { RecordKind, RecordStatus } from '@shared/accounting';
import type { Db } from '../db';

/** Marks everything ProTech OS writes, so the inbound read never takes it for the bookkeeper's own entry. */
export const MARKER = '[ProTech OS]';

export const usd = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export async function getLink(db: Db, localType: string, localId: string): Promise<AccountingLink | null> {
  const [l] = await db.select().from(accountingLinks).where(and(eq(accountingLinks.localType, localType), eq(accountingLinks.localId, localId)));
  return l ?? null;
}

export async function findLinkByQbo(db: Db, localType: string, qboType: string, qboId: string): Promise<AccountingLink | null> {
  const [l] = await db.select().from(accountingLinks).where(and(eq(accountingLinks.localType, localType), eq(accountingLinks.qboType, qboType), eq(accountingLinks.qboId, qboId)));
  return l ?? null;
}

export async function saveLink(db: Db, l: { localType: string; localId: string; qboType: string; qboId: string; syncToken?: string | null; origin?: 'protech' | 'matched' | 'quickbooks'; state?: 'active' | 'voided'; data?: Record<string, unknown> | null }) {
  const values = { qboType: l.qboType, qboId: l.qboId, syncToken: l.syncToken ?? null, origin: l.origin ?? 'protech', state: l.state ?? 'active', data: l.data ?? null, updatedAt: new Date() };
  const [row] = await db.insert(accountingLinks).values({ localType: l.localType, localId: l.localId, ...values })
    .onConflictDoUpdate({ target: [accountingLinks.localType, accountingLinks.localId], set: values }).returning();
  return row!;
}

export async function updateLink(db: Db, id: string, patch: Partial<Pick<AccountingLink, 'syncToken' | 'state' | 'data'>>) {
  await db.update(accountingLinks).set({ ...patch, updatedAt: new Date() }).where(eq(accountingLinks.id, id));
}

export async function recordByKey(db: Db, dedupeKey: string): Promise<AccountingRecord | null> {
  const [r] = await db.select().from(accountingRecords).where(eq(accountingRecords.dedupeKey, dedupeKey));
  return r ?? null;
}

export async function loadRecord(db: Db, id: string): Promise<AccountingRecord | null> {
  const [r] = await db.select().from(accountingRecords).where(eq(accountingRecords.id, id));
  return r ?? null;
}

export interface NewRecord {
  dedupeKey: string; kind: RecordKind; direction?: 'out' | 'in'; summary: string; amountCents?: number | null;
  invoiceId?: string | null; paymentId?: string | null; customerId?: string | null; jobId?: string | null;
  payload?: Record<string, unknown>; status?: RecordStatus; waitingFor?: string | null; detail?: string | null;
  qboType?: string | null; qboId?: string | null; sentAt?: Date | null;
}

/** Inserts a record once per dedupe key; returns the existing one when it is already there. */
export async function addRecord(db: Db, r: NewRecord): Promise<AccountingRecord> {
  const [row] = await db.insert(accountingRecords).values({
    dedupeKey: r.dedupeKey, kind: r.kind, direction: r.direction ?? 'out', summary: r.summary.slice(0, 300), amountCents: r.amountCents ?? null,
    invoiceId: r.invoiceId ?? null, paymentId: r.paymentId ?? null, customerId: r.customerId ?? null, jobId: r.jobId ?? null,
    payload: r.payload ?? {}, status: r.status ?? 'waiting', waitingFor: r.waitingFor ?? null, detail: r.detail ?? null,
    qboType: r.qboType ?? null, qboId: r.qboId ?? null, sentAt: r.sentAt ?? null, requestId: randomUUID(),
  }).onConflictDoNothing().returning();
  return row ?? (await recordByKey(db, r.dedupeKey))!;
}

export async function updateRecord(db: Db, id: string, patch: Partial<Omit<AccountingRecord, 'id' | 'createdAt'>>) {
  const [row] = await db.update(accountingRecords).set({ ...patch, updatedAt: new Date() }).where(eq(accountingRecords.id, id)).returning();
  return row!;
}

type Row = Record<string, unknown>;
export interface Names { customerId: string | null; customerName: string | null; jobId: string | null; jobName: string | null; jobNumber: string | null }

/** Customer and job names (the job's customer when only the job is known). */
export async function names(db: Db, customerId: string | null | undefined, jobId: string | null | undefined): Promise<Names> {
  let cid = customerId ?? null;
  let jobName: string | null = null;
  let jobNumber: string | null = null;
  if (jobId) {
    const [j] = (await db.execute(sql`select name, number, customer_id from core.projects where id = ${jobId}`)).rows as Row[];
    if (j) {
      jobName = String(j.name);
      jobNumber = (j.number as string | null) ?? null;
      cid = cid ?? ((j.customer_id as string | null) ?? null);
    }
  }
  let customerName: string | null = null;
  if (cid) {
    const [c] = (await db.execute(sql`select display_name from core.customers where id = ${cid}`)).rows as Row[];
    customerName = (c?.display_name as string | null) ?? null;
  }
  return { customerId: cid, customerName, jobId: jobId ?? null, jobName, jobNumber };
}

export const jobLabel = (n: Pick<Names, 'jobName' | 'jobNumber'>) => (n.jobName ? `${n.jobName}${n.jobNumber ? ` (${n.jobNumber})` : ''}` : null);
