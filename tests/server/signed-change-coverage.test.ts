import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changeOrders, clientDocuments, customers, invoices, projects, properties } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { reconcileJob } from '../../server/money/job-reconciliation';
import { signedChangeCoverage } from '../../server/money/signed-change-coverage';
import { createUser, db, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('PROTECH_OWNER_USER_ID', undefined);
  await resetDb();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

async function fixture() {
  const user = await createUser({ role: 'admin', email: 'owner@example.test' });
  const owner = (await loadPrincipal(db, user.id))!;
  const [customer] = await db.insert(customers).values({ displayName: 'Private example' }).returning();
  const customerId = customer!.id;
  const job = async (patch: Partial<typeof projects.$inferInsert> = {}) => (await db.insert(projects)
    .values({ name: 'Private room', customerId, ...patch }).returning())[0]!.id;
  let seq = 0;
  const signed = async (jobId: string, patch: Partial<typeof clientDocuments.$inferInsert> = {}, status = 'sent') => {
    const [change] = await db.insert(changeOrders).values({ jobId, seq: ++seq, status }).returning();
    const [doc] = await db.insert(clientDocuments).values({
      jobId, customerId, changeOrderId: change!.id, refId: change!.id, kind: 'change_order',
      signedAt: new Date(), acceptedAt: new Date(), acceptedTotalCents: 50_000, title: 'Private change', ...patch,
    }).returning();
    return doc!;
  };
  const bill = (doc: typeof clientDocuments.$inferSelect, patch: Partial<typeof invoices.$inferInsert> = {}) => ({
    jobId: doc.jobId, customerId, kind: 'change_order', changeOrderId: doc.changeOrderId,
    number: randomUUID(), sourceKey: randomUUID(), label: 'Private work', amountCents: 50_000,
    payToken: randomUUID(), ...patch,
  });
  return { owner, customerId, job, signed, bill, read: () => signedChangeCoverage(db, owner) };
}

it('matches job reconciliation, counts each job once and uses issued amounts even if payment has not arrived', async () => {
  const { job, customerId, signed, bill, read } = await fixture();
  const first = await job(), completed = await job({ status: 'completed', completedAt: new Date() });
  const one = await signed(first), two = await signed(first), three = await signed(completed);
  await db.insert(invoices).values([
    bill(one, { amountCents: 20_000, status: 'paid', paidCents: 20_000 }),
    bill(two, { status: 'void' }), bill(three, { voidedAt: new Date() }), bill(three, { status: 'draft' }),
  ]);
  const remaining = async () => (await reconcileJob(db, first, customerId)).billing.unbilledChangesCents;
  expect(await remaining()).toBe(80_000);
  expect(await read()).toEqual({ incompleteJobs: 2, uncertainJobs: 0 });
  await db.insert(invoices).values([
    bill(one, { amountCents: 30_000, status: 'sent' }),
    bill(two, { status: 'partially_paid', paidCents: 1 }), bill(three),
  ]);
  expect(await remaining()).toBe(0);
  expect(await read()).toEqual({ incompleteJobs: 0, uncertainJobs: 0 });
});

it('ignores unsigned offers, declines, courtesy work, credits, zero amounts and inactive projects', async () => {
  const { job, signed, read } = await fixture();
  const id = await job();
  await signed(id, { acceptedAt: null, signedAt: null }, 'approved');
  await signed(id, { declinedAt: new Date() });
  await signed(id, {}, 'declined');
  await signed(id, {}, 'courtesy');
  await signed(id, { acceptedTotalCents: 0 });
  await signed(id, { acceptedTotalCents: -50_000 });
  await signed(await job({ status: 'cancelled' }));
  expect(await read()).toEqual({ incompleteJobs: 0, uncertainJobs: 0 });
});

it('separates incomplete signatures, wrong references, missing change links and duplicate documents from valid work', async () => {
  const { job, signed, read } = await fixture();
  const mixed = await job();
  await signed(mixed);
  await signed(mixed, { acceptedAt: null });
  await signed(mixed, { signedAt: null });
  await signed(await job(), { refId: randomUUID() });
  await signed(await job(), { changeOrderId: null });
  await signed(await job(), { acceptedTotalCents: null });
  await signed(await job(), { signingTotalCents: 30_000 });
  const duplicate = await signed(await job());
  await db.insert(clientDocuments).values({ ...duplicate, id: randomUUID(), refId: randomUUID() });
  expect(await read()).toEqual({ incompleteJobs: 1, uncertainJobs: 6 });
});

it('holds stale site snapshots, mismatched customers and properties, and moved changes for review', async () => {
  const { job, signed, customerId, read } = await fixture();
  const [other] = await db.insert(customers).values({ displayName: 'Private example' }).returning();
  const [site] = await db.insert(properties).values({ customerId: other!.id, address1: 'Test street' }).returning();
  await signed(await job({ propertyId: site!.id }));
  await signed(await job(), { customerId: other!.id });
  const moved = await signed(await job());
  await db.update(changeOrders).set({ reviewedSite: { customerId, propertyId: randomUUID() } })
    .where(eq(changeOrders.id, moved.changeOrderId!));
  const target = await job();
  await signed(await job(), { jobId: target });
  expect(await read()).toEqual({ incompleteJobs: 0, uncertainJobs: 4 });
});

it('keeps excess, unlinked, conflicting or misdirected invoice evidence out of valid shortfalls', async () => {
  const { job, signed, bill, read } = await fixture();
  const [other] = await db.insert(customers).values({ displayName: 'Private person' }).returning();
  const mixed = await job();
  await signed(mixed);
  await db.insert(invoices).values([
    bill(await signed(mixed), { amountCents: 100_000 }),
    bill(await signed(await job()), { changeOrderId: null }),
    bill(await signed(await job()), { customerId: other!.id }),
    bill(await signed(await job()), { kind: 'other' }),
    bill(await signed(await job()), { jobId: await job() }),
    bill(await signed(await job()), { milestoneId: randomUUID() }),
  ]);
  await signed(await job(), { invoiceId: randomUUID() });
  expect(await read()).toEqual({ incompleteJobs: 1, uncertainJobs: 7 });
});

it('uses one aggregate snapshot, ignores an uncommitted invoice and observes it after commit', async () => {
  const { job, signed, bill, read } = await fixture();
  const doc = await signed(await job());
  await db.transaction(async tx => {
    await tx.insert(invoices).values(bill(doc));
    expect(await read()).toEqual({ incompleteJobs: 1, uncertainJobs: 0 });
  });
  const query = vi.spyOn(db, 'execute');
  expect(await read()).toEqual({ incompleteJobs: 0, uncertainJobs: 0 });
  expect(query).toHaveBeenCalledTimes(1);
});

it('requires the operations owner and every operations scope before reading any change or invoice', async () => {
  const { owner, read } = await fixture();
  const second = await createUser({ role: 'admin', email: 'another@example.test' });
  const pm = await createUser({ role: 'project_manager', email: 'pm@example.test' });
  const actors = await Promise.all([loadPrincipal(db, second.id), loadPrincipal(db, pm.id)]);
  const scopes = ['core','crm','projects','proposals','balances','missioncontrol','purchasing','inventory'].map(s => s + ':read');
  const bot = { ...owner, via: 'token' as const, scopes };
  const query = vi.spyOn(db, 'execute');
  await expect(read()).rejects.toMatchObject({ status: 403 });
  vi.stubEnv('PROTECH_OWNER_USER_ID', owner.userId);
  for (const actor of actors) await expect(signedChangeCoverage(db, actor!)).rejects.toMatchObject({ status: 403 });
  await expect(signedChangeCoverage(db, { ...owner, via: 'device' })).rejects.toMatchObject({ status: 403 });
  await expect(signedChangeCoverage(db, { ...owner, access: { ...owner.access, balances: 'none' } }))
    .rejects.toMatchObject({ status: 403 });
  for (const scope of scopes) await expect(signedChangeCoverage(db,
    { ...bot, scopes: scopes.filter(s => s !== scope) })).rejects.toMatchObject({ status: 403 });
  expect(query).not.toHaveBeenCalled();
  expect(await signedChangeCoverage(db, bot)).toEqual({ incompleteJobs: 0, uncertainJobs: 0 });
});
