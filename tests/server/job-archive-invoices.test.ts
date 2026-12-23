import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, customers, invoiceMilestones, invoiceSchedules, invoices, payments, projects } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { createMilestoneSchedule } from '../../server/money/milestones';
import { runInvoiceAutomation } from '../../server/money/automation';
import { issue } from '../../server/money/invoices';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

async function entry(customer: string | null, kind: 'account' | 'invoice', key: string, data: object) {
  await db.execute(sql`insert into core.dtools_archive(kind,source_key,customer_id,sealed)
    values(${kind},${key},${customer},${seal({ kind, key, data })})`);
}
const historical = { accountNumber: 'C-14', projectNumber: 'P-42', currency: 'USD', amountCents: 600_000,
  invoiceNumber: 'DT-551', status: 'Paid', date: '2025-03-02', accountName: 'Private person',
  paymentLink: 'https://private.invalid', accountMatch: 'Private mapping', discrepancies: [] };

async function fixture() {
  const admin = await createUser({ email: 'test-office@example.test', role: 'admin' });
  const office = await loggedIn(admin.email);
  const [customer] = await db.insert(customers).values({ displayName: 'Private person', email: 'synthetic@example.test',
    firstName: 'Test' }).returning();
  const customerId = customer!.id;
  const [job] = await db.insert(projects).values({ customerId, number: 'P-42', dtoolsId: 'legacy',
    priceCents: 1_200_000, name: 'Sample room' }).returning();
  const id = job!.id;
  await entry(customerId, 'account', 'C-14', { accountNumber: 'C-14', customerId });
  await entry(customerId, 'invoice', 'test', historical);
  const url = '/api/money/jobs/' + id;
  const context = async () => (await office.get(url + '/invoices').expect(200)).body.history;
  const review = async () => ({ revision: (await context()).revision, distinctCharge: true });
  const manual = (archiveReview?: object) => office.post('/api/money/invoices').send({
    jobId: id, kind: 'other', label: 'New scope', amountCents: 100_000, send: 'none', archiveReview,
  });
  return { id, customerId, admin, office, url, context, review, manual };
}

describe('D-Tools history stays separate from native invoices', () => {
  it('requires the entire project number and verified customer account, never a name, prefix or a foreign customer', async () => {
    const { id, customerId, context, office, url } = await fixture();
    const [other] = await db.insert(customers).values({ displayName: historical.accountName }).returning();
    await entry(other!.id, 'invoice', 'other', { ...historical, invoiceNumber: 'WRONG-CUSTOMER' });
    await entry(customerId, 'invoice', 'prefix', { ...historical, projectNumber: 'P-420', invoiceNumber: 'WRONG-PROJECT' });
    await entry(customerId, 'invoice', 'different', { ...historical, projectNumber: ['P-42'], invoiceNumber: 'BAD-TYPE' });
    await entry(customerId, 'invoice', 'unverified', { ...historical, accountNumber: 'C-UNKNOWN', invoiceNumber: 'WRONG-ACCOUNT' });
    const raw = await db.execute(sql`select * from core.dtools_archive order by source_key`);
    const data = (await office.get(url + '/invoices').expect(200)).body;
    expect(data).toMatchObject({ schedule: null, milestones: [], history: { readOnly: true, needsReconciliation: true } });
    expect(data.history.rows).toEqual([{ number: 'DT-551', amountCents: 600_000, date: '2025-03-02', match: 'unmatched' }]);
    expect(JSON.stringify(data.history)).not.toMatch(/private|paid|paymentLink|C-14|wrong-|BAD-TYPE|sealed|https:/i);
    const billing = (await office.get(url + '/billing').expect(200)).body;
    expect(billing).toMatchObject({ invoices: [], payments: [], totals: { invoicedCents: 0, paidCents: 0, balanceCents: 0 } });
    expect(billing.history.rows).toEqual(data.history.rows);
    await db.update(projects).set({ number: 'P-4' }).where(eq(projects.id, id));
    expect(await context()).toMatchObject({ needsReconciliation: true, rows: [] });
    await db.update(projects).set({ number: 'P-42', customerId: other!.id }).where(eq(projects.id, id));
    expect(await context()).toMatchObject({ needsReconciliation: true, rows: [] });
    expect((await db.execute(sql`select * from core.dtools_archive order by source_key`)).rows).toEqual(raw.rows);
    expect(await db.select().from(invoiceSchedules)).toEqual([]);
    expect(await db.select().from(payments)).toEqual([]);
  });

  it('shows review without disclosing ambiguous, damaged or incorrectly linked history', async () => {
    const { customerId, context, manual } = await fixture();
    const [second] = await db.insert(projects).values({ customerId, number: 'P-42', name: 'Second' }).returning();
    expect(await context()).toMatchObject({ needsReconciliation: true, rows: [] });
    await db.update(projects).set({ number: 'Other' }).where(eq(projects.id, second!.id));
    await db.execute(sql`update core.dtools_archive set sealed='invalid' where kind='invoice'`);
    expect(await context()).toMatchObject({ needsReconciliation: true, rows: [] });
    await manual().expect(409);
  });

  it('requires fresh explicit manual review, prevents replay and audits the distinct charge in the same transaction', async () => {
    const { id, customerId, manual, review, admin } = await fixture();
    const stale = await review();
    await manual().expect(409);
    await manual({ ...stale, distinctCharge: false }).expect(400);
    await entry(customerId, 'invoice', 'another', { ...historical, invoiceNumber: 'DT-558', amountCents: 100_000 });
    await manual(stale).expect(409);
    expect(await db.select().from(invoices)).toEqual([]);
    const fresh = await review();
    const responses = await Promise.all([manual(fresh), manual(fresh)]);
    expect(responses.map(r => r.status).sort()).toEqual([201,409]);
    const native = await db.select().from(invoices);
    expect(native).toHaveLength(1);
    expect(native[0]).toMatchObject({ jobId: id, amountCents: 100_000, paidCents: 0, sentAt: null });
    const approvals = await db.select().from(auditLog).where(eq(auditLog.action, 'invoice.archive_reconciled'));
    expect(approvals).toMatchObject([{ actorUserId: admin.id, entityId: native[0]!.id,
      after: { revision: fresh.revision, distinctCharge: true, records: 2 } }]);
    expect(JSON.stringify(approvals)).not.toMatch(/DT-551|private|C-14|Cents|payUrl/i);
    expect(await db.select().from(payments)).toHaveLength(0);
  });

  it('retains existing external number protection, preserves signed exceptions and keeps legacy automation off', async () => {
    const { id, office, url, context } = await fixture();
    const { schedule, milestones } = await createMilestoneSchedule(db, id, {
      userId: null, terms: 'custom', milestones: [
        { label: 'Signed first installment', percent: 50, trigger: 'acceptance' },
        { label: 'Agreed balance', percent: 50, trigger: 'substantial_completion' },
      ],
    });
    expect(schedule.autoInvoice).toBe(false);
    expect(milestones.map(m => m.amountCents)).toEqual([600_000, 600_000]);
    await office.put(url + '/auto-invoice').send({ enabled: true }).expect(409);
    await db.update(invoiceSchedules).set({ autoInvoice: true }).where(eq(invoiceSchedules.jobId, id));
    expect((await runInvoiceAutomation(db)).issued).toEqual([]);
    const deposit = milestones[0]!;
    const path = '/api/money/milestones/' + deposit.id;
    expect((await office.get(path + '/check').expect(200)).body.ok).toBe(false);
    await office.post(path + '/issue').expect(409);
    await expect(issue(db, { sourceKey: 'milestone:' + deposit.id, jobId: id, customerId: null,
      milestoneId: deposit.id, label: deposit.label, amountCents: deposit.amountCents, kind: 'deposit', dispatch: false,
    })).rejects.toMatchObject({ code: 'archive_review' });
    await office.post(path + '/invoiced').send({ invoiceNumber: 'DT-551', override: 'Checked with original records' }).expect(200);
    expect(await context()).toMatchObject({ needsReconciliation: false, rows: [{ match: 'external' }] });
    await office.post(path + '/issue').expect(409);
    expect(await db.select().from(invoices)).toHaveLength(0);
    expect((await db.select().from(invoiceMilestones).where(eq(invoiceMilestones.id, deposit.id)))[0]).toMatchObject({
      amountCents: 600_000, invoiceNumber: 'DT-551', paidAt: null,
    });
  });

  it('requires finance plus CRM permissions for job-specific financial tools and exposes no private archive fields', async () => {
    const { id, admin, office, url } = await fixture();
    const field = await createUser({ email: 'technician@example.test', role: 'technician' });
    const pm = await createUser({ email: 'pm@example.test', role: 'project_manager' });
    const token = async (userId: string, scopes: string[]) => (await office.post('/api/admin/tokens')
      .send({ name: 'Test history', userId, scopes }).expect(201)).body.token;
    const scopes = ['balances:read','crm:read'];
    const call = (key: string, name: string, input: object = { jobId: id }) => request(app)
      .post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + key).send(input);
    for (const user of [field, pm]) {
      const session = await loggedIn(user.email);
      await session.get(url + '/invoices').expect(403);
      await session.get(url + '/billing').expect(403);
      await call(await token(user.id, scopes), 'money_milestones').expect(403);
    }
    const read = await token(admin.id, scopes);
    await call(await token(admin.id, ['balances:read']), 'money_milestones').expect(403);
    await call(await token(admin.id, ['crm:read']), 'money_invoices').expect(403);
    const history = (await call(read, 'money_milestones').expect(200)).body.result.history;
    expect(history).toMatchObject({ needsReconciliation: true, rows: [{ number: 'DT-551' }] });
    expect(JSON.stringify(history)).not.toMatch(/revision|private|C-14|sealed|https:|paid/i);
    expect((await call(read, 'money_invoices').expect(200)).body.result).toMatchObject({ invoices: [], history });
    const { milestones } = await createMilestoneSchedule(db, id, { terms: 'standard', userId: admin.id });
    const check = await call(read, 'money_milestone_check', { milestoneId: milestones[0]!.id }).expect(200);
    expect(check.body.result).toMatchObject({ ok: false, history });
    await request(app).post('/api/money/milestones/' + milestones[0]!.id + '/issue').set('Authorization', 'Bearer ' + read).expect(403);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.module, 'balances'),eq(auditLog.action,'invoice.archive_reconciled')))).toHaveLength(0);
  });
});
