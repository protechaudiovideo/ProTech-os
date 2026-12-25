import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { contacts, customers, projects, properties } from '@shared/schema';
import { applyProject, applyService } from '../../server/dtools/projects';
import { resetEnvCache } from '../../server/env';
import { decode, type Row } from '../../server/proposals/os/history-snapshot';
import { db, resetDb } from './helpers';

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
});
beforeEach(resetDb);

const person = {
  id: 'dt-client', name: 'Cora Example', email: 'cora@example.test', type: 'Residential', number: 'C-1',
  modifiedDate: '2026-10-19T16:00:00Z',
  billingAddress: { addressLine1: '155 Test Ave', city: 'Testville', postalCode: '19288' },
  contacts: [{ id: 'contact-1', name: 'Jon Example', mobile: '215-555-0101', isPrimary: true }],
};
const job = {
  id: 'dt-project', clientId: person.id, name: 'Cinema', number: 'P-10', modifiedDate: '2026-10-27T18:00:00Z',
  stage: 'Installation', stageGroup: 'In progress', systemState: 'Active', price: 4284.79,
  createdDate: '2026-09-01T10:00:00Z', projectManager: 'Derek', isArchived: false,
};
async function history(kind: string) {
  return (await db.execute<Row>(sql`select * from proposals.dt_history where kind=${kind} and published`)).rows;
}

describe('D-Tools customer and project refresh', () => {
  it('mirrors the exact client, contacts and sites once and keeps edits made here', async () => {
    expect(await applyProject(db, 'client', person, null)).toBe('created');
    const [before] = await history('client');
    expect(before.payload).not.toContain(person.email);
    expect(decode(before)).toEqual(person);
    expect(await applyProject(db, 'client', person, null)).toBe('unchanged');
    expect((await history('client'))[0].payload).toBe(before.payload);
    const [row] = await db.select().from(customers);
    await db.update(customers).set({ displayName: 'Cora and Jon', notes: 'Local' }).where(eq(customers.id, row.id));
    await db.update(contacts).set({ mobile: '267-555-0188' });
    await db.execute(sql`update proposals.dt_history set local_id='cl_123' where kind='client'`);
    const updated = { ...person, name: 'Different name', email: 'new@example.test',
      contacts: [{ ...person.contacts[0], mobile: '215-555-0133' }] };
    expect(await applyProject(db, 'client', updated, null)).toBe('review');
    expect(await db.select().from(customers)).toMatchObject([{ id: row.id, displayName: 'Cora and Jon', notes: 'Local', email: updated.email }]);
    expect(await db.select().from(contacts)).toMatchObject([{ mobile: '267-555-0188' }]);
    expect(await db.select().from(properties)).toMatchObject([{ address1: '155 Test Ave', isBilling: true }]);
    const [after] = await history('client');
    expect(after.local_id).toBe('cl_123');
    expect(decode(after)).toEqual(updated);
  });

  it('establishes an existing CRM baseline without replacing corrections or reporting false conflicts', async () => {
    const [legacy] = await db.insert(customers).values({
      source: 'dtools', dtoolsId: person.id, displayName: 'Cora Example (owner)',
      dtoolsModifiedAt: new Date(person.modifiedDate), email: person.email,
    }).returning();
    await db.insert(contacts).values({ customerId: legacy.id, name: 'John', dtoolsId: 'contact-1', notes: 'Call first' });
    expect(await applyProject(db, 'client', person, null)).toBe('created');
    expect(await applyProject(db, 'client', person, null)).toBe('unchanged');
    expect(await db.select().from(customers)).toEqual([legacy]);
    const changed = { ...person, modifiedDate: '2026-11-20T12:00:00Z', email: 'owner@example.test' };
    expect(await applyProject(db, 'client', changed, null)).toBe('updated');
    expect(await db.select().from(customers)).toMatchObject([{ displayName: legacy.displayName, email: changed.email }]);
    expect(await db.select().from(contacts)).toMatchObject([{ name: 'John', notes: 'Call first' }]);
  });

  it('refreshes stages and totals even when source modification times are unchanged, with no order or materials writes', async () => {
    await applyProject(db, 'client', person, null);
    const extra = { timeEntries: [{ id: 't1' }], purchaseOrders: [{ id: 'po-1' }] };
    expect(await applyProject(db, 'project', { ...job, ...extra }, person.id)).toBe('created');
    expect(await applyProject(db, 'project', job, person.id)).toBe('unchanged');
    const [existing] = await db.select().from(projects);
    expect(existing).toMatchObject({ dtoolsStage: 'Installation', priceCents: 428479, status: 'active' });
    const complete = { ...job, stage: 'Closeout', price: 5300.25, systemState: 'Completed', completedDate: '2026-12-15T16:00:00Z' };
    expect(await applyProject(db, 'project', complete, person.id)).toBe('updated');
    expect(await db.select().from(projects)).toMatchObject([{ id: existing.id, status: 'completed',
      completedAt: new Date(complete.completedDate), dtoolsStage: 'Closeout', priceCents: 530025 }]);
    expect(await applyProject(db, 'project', { ...complete, isArchived: true }, person.id)).toBe('updated');
    expect((await db.select().from(projects))[0].status).toBe('archived');
    expect(await applyProject(db, 'project', { ...job, price: 0 }, person.id)).toBe('updated');
    expect(await db.select().from(projects)).toMatchObject([{ id: existing.id, completedAt: null, status: 'active', priceCents: 0 }]);
    expect(decode((await history('project'))[0])).toMatchObject(extra);
    expect((await db.execute(sql`select 1 from projects.projects union all select 1 from proposals.job_handoffs
      union all select 1 from projects.items`)).rows).toHaveLength(0);
  });

  it('retains sealed change orders and service terms without opening a contract or accepting a quote', async () => {
    await applyProject(db, 'client', person, null);
    await applyProject(db, 'project', job, person.id);
    const co = { id: 'co1', number: 'CO-1', projectId: job.id, status: 'Declined', price: -40.12, items: [{ id: 'unit1' }] };
    const plan = { id: 'sc1', projectId: job.id, clientId: person.id, number: 'SC-1', price: 60, isActive: true };
    expect(await applyProject(db, 'changeOrder', co, job.id)).toBe('created');
    expect(await applyProject(db, 'changeOrder', { ...co, status: 'Accepted' }, job.id)).toBe('updated');
    expect(await applyProject(db, 'changeOrder', { ...co, status: 'Accepted' }, job.id)).toBe('unchanged');
    expect(decode((await history('change'))[0])).toEqual({ ...co, status: 'Accepted' });
    expect(await applyService(db, plan)).toBe('created');
    expect(await applyService(db, plan)).toBe('unchanged');
    expect(await applyService(db, { ...plan, clientId: 'other' })).toBe('review');
    expect(decode((await history('service'))[0])).toEqual(plan);
    expect((await db.execute(sql`select 1 from core.service_plans union all select 1 from proposals.projects`)).rows).toHaveLength(0);
  });

  it('never reassigns an existing project, duplicates a manual client, or revives a removed record', async () => {
    await db.insert(customers).values({ displayName: 'Native customer', email: person.email });
    expect(await applyProject(db, 'client', person, null)).toBe('review');
    expect(await db.select().from(customers)).toHaveLength(1);
    expect(await applyProject(db, 'project', job, person.id)).toBe('review');
    expect(await db.select().from(projects)).toHaveLength(0);
    const [removed] = await db.insert(customers).values({ displayName: 'Retired', dtoolsId: person.id, removedAt: new Date() }).returning();
    await applyProject(db, 'client', person, null);
    expect(await applyProject(db, 'project', job, person.id)).toBe('review');
    expect(await db.select().from(customers).where(eq(customers.id, removed.id))).toEqual([removed]);
    await db.update(customers).set({ removedAt: null }).where(eq(customers.id, removed.id));
    expect(await applyProject(db, 'project', job, person.id)).toBe('created');
    expect(await applyProject(db, 'project', { ...job, clientId: 'other' }, 'other')).toBe('review');
    expect(await applyProject(db, 'project', { ...job, price: 1, modifiedDate: '2024-02-04' }, person.id)).toBe('review');
    expect((await db.select().from(projects))[0]).toMatchObject({ customerId: removed.id, priceCents: 428479 });
    expect(decode((await history('project'))[0])).toEqual(job);
  });

  it('keeps a native project and its operational list intact if a potential collision needs review', async () => {
    await applyProject(db, 'client', person, null);
    const [client] = await db.select().from(customers);
    const [local] = await db.insert(projects).values({ name: job.name, customerId: client.id }).returning();
    await db.execute(sql`insert into projects.projects(name,core_project_id,status) values('Local list',${local.id},'Active')`);
    expect(await applyProject(db, 'project', job, person.id)).toBe('review');
    expect(await applyProject(db, 'project', { ...job, name: 'New title' }, person.id)).toBe('review');
    expect(await history('project')).toHaveLength(0);
    expect(await db.select().from(projects)).toEqual([local]);
    expect((await db.execute(sql`select name,status from projects.projects`)).rows).toEqual([{name:'Local list',status:'Active'}]);
    expect(await applyProject(db, 'project', { ...job, clientId: null }, null)).toBe('review');
  });

  it('uses folded customer IDs and refuses to overwrite a pending transfer', async () => {
    const [kept] = await db.insert(customers).values({ displayName: 'Kept' }).returning();
    await db.insert(customers).values({ displayName: 'Folded', mergedIntoId: kept.id, dtoolsId: person.id });
    await applyProject(db, 'client', person, null);
    expect(await applyProject(db, 'project', job, person.id)).toBe('created');
    expect((await db.select().from(projects))[0].customerId).toBe(kept.id);
    await db.execute(sql`insert into proposals.dt_history(kind,source_id) values('change','pending')`);
    expect(await applyProject(db, 'changeOrder', { id: 'pending', projectId: job.id }, job.id)).toBe('review');
    expect(await history('change')).toHaveLength(0);
  });
});
