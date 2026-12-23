import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { customers, projects as jobs, properties } from '@shared/schema';
import { projects } from '@shared/schema/timeclock';
import { projectDirectory, reviewCsv, selectableProject, syncProjectDirectory } from '../../server/timeclock/project-directory';
import { setProposalsContext } from '../../server/proposals';
import { createUser, loggedIn, db, resetDb } from './helpers';

beforeEach(resetDb);

const address = { address1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010' };
const legacy = { name: 'Riley Fox', clientName: 'Riley Fox', address: '12 Oak St., Bryn Mawr, PA 19010' };

async function fixture() {
  const [client] = await db.insert(customers).values({ displayName: 'Riley Fox' }).returning();
  const [site] = await db.insert(properties).values({ customerId: client.id, ...address }).returning();
  const [job] = await db.insert(jobs).values({
    customerId: client.id, propertyId: site.id, name: 'Whole home audio', number: 'P-71', dtoolsStage: 'Deposit Paid',
  }).returning();
  return { client, site, job };
}

async function picker() {
  return (await projectDirectory(false)).filter(row => row.selectable);
}

describe('Timeclock client and job directory', () => {
  it('publishes one job even when acceptance and the scheduled sync race, then reflects client edits', async () => {
    const { client, job } = await fixture();
    await Promise.all([syncProjectDirectory(), syncProjectDirectory()]);
    expect(await db.select().from(projects)).toHaveLength(1);
    const [row] = await picker();
    expect(row).toMatchObject({ coreProjectId: job.id, clientName: client.displayName, address: expect.stringContaining('12 Oak Street') });
    await db.update(customers).set({ kind: 'commercial', companyName: 'Oak Theatre' }).where(eq(customers.id, client.id));
    expect((await selectableProject(row.id))?.clientName).toBe('Oak Theatre');
    await db.update(customers).set({ isActive: false }).where(eq(customers.id, client.id));
    expect(await selectableProject(row.id)).toBeUndefined();
  });

  it('preserves the old project ID when both client and full site match after normalization', async () => {
    const { job } = await fixture();
    const [old] = await db.insert(projects).values({ ...legacy, clientName: 'RILEY FOX' }).returning();
    await syncProjectDirectory();
    await syncProjectDirectory();
    expect(await db.select().from(projects)).toEqual([expect.objectContaining({ id: old.id, coreProjectId: job.id })]);
    expect((await picker()).map(row => row.id)).toEqual([old.id]);
  });

  it('recognizes an optional US suffix but never assigns prior hours to a repeat client by site alone', async () => {
    const { client, job } = await fixture();
    const [old] = await db.insert(projects).values({ ...legacy, address: '12 Oak Street, Bryn Mawr, PA, USA' }).returning();
    await syncProjectDirectory();
    expect((await picker())[0].id).toBe(old.id);
    await db.update(jobs).set({ status: 'completed' }).where(eq(jobs.id,job.id));
    const [second] = await db.insert(jobs).values({ customerId: client.id, name: 'New phase', dtoolsStage: 'Prewire' }).returning();
    const [unassigned] = await db.insert(projects).values(legacy).returning();
    await syncProjectDirectory();
    expect(await selectableProject(unassigned.id)).toBeUndefined();
    expect(await picker()).toEqual([expect.objectContaining({ coreProjectId: second.id })]);
  });

  it('keeps historical street and unit conflicts unlinked while publishing the actual job site', async () => {
    const { job } = await fixture();
    const old = await db.insert(projects).values([
      { ...legacy, address: '17 Oak St, Bryn Mawr, PA 19010' },
      { ...legacy, address: '12 Oak St, Unit 8, Bryn Mawr, PA 19010' },
    ]).returning();
    await syncProjectDirectory();
    expect(await picker()).toEqual([expect.objectContaining({ coreProjectId: job.id, address: expect.stringContaining('12 Oak Street') })]);
    const admin = await projectDirectory(true);
    for (const row of old) {
      expect(admin.find(p => p.id === row.id)).toMatchObject({
        coreProjectId: null, address: row.address, selectable: false, selectionIssue: expect.any(String),
      });
      expect(await selectableProject(row.id)).toBeUndefined();
    }
  });

  it('requires a specific site for a multi-site client and excludes billing addresses from inference', async () => {
    const { client, job } = await fixture();
    const [other] = await db.insert(properties).values({ ...address, customerId: client.id, address1: '99 Oak Street' }).returning();
    await db.update(jobs).set({ propertyId: null }).where(eq(jobs.id, job.id));
    await syncProjectDirectory();
    expect(await picker()).toHaveLength(0);
    await db.update(properties).set({ isBilling: true }).where(eq(properties.id, other.id));
    await syncProjectDirectory();
    expect(await picker()).toEqual([expect.objectContaining({ address: expect.stringContaining('12 Oak Street') })]);
  });

  it('withholds unaccepted work and invalidates stale selections after completion or archival', async () => {
    const { job } = await fixture();
    await db.update(jobs).set({ dtoolsStage: null }).where(eq(jobs.id, job.id));
    await syncProjectDirectory();
    expect(await picker()).toHaveLength(0);
    await db.update(jobs).set({ dtoolsStage: 'Installation' }).where(eq(jobs.id, job.id));
    await syncProjectDirectory();
    const [row] = await picker();
    await db.update(jobs).set({ completedAt: new Date() }).where(eq(jobs.id, job.id));
    expect(await selectableProject(row.id)).toBeUndefined();
    await db.update(jobs).set({ completedAt: null, status: 'archived' }).where(eq(jobs.id, job.id));
    expect(await selectableProject(row.id)).toBeUndefined();
    await db.update(jobs).set({ status: 'active' }).where(eq(jobs.id, job.id));
    await db.update(projects).set({ status: 'archived' }).where(eq(projects.id, row.id));
    await syncProjectDirectory();
    expect(await picker()).toHaveLength(0);
  });

  it('quotes review data and neutralizes spreadsheet formulas in legacy labels', async () => {
    await db.insert(projects).values({ name: '=1+2', clientName: '=1+2', address: '7 "Elm", PA' });
    const report = await reviewCsv();
    expect(report).toContain('"7 ""Elm"", PA"');
    expect(report).toContain("'=1+2");
    expect(report).not.toContain('"=1+2"');
  });

  it('adds a client with a service site only after proposal acceptance, without waiting for a scheduled sync', async () => {
    setProposalsContext(undefined);
    await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat Manager' });
    const pm = await loggedIn('pm@example.com');
    const run = async (command: object) => {
      const revision = (await pm.get('/api/proposals/workspace')).body.revision;
      const r = await pm.post('/api/proposals/workspace').send({ command, revision });
      expect(r.status).toBe(200);
      return r.body.selectedId as string;
    };
    const clientId = await run({ type: 'client.save', client: { name: 'Timeline Family', email: 'timeline@example.com' } });
    const [account] = await db.select().from(customers).where(eq(customers.email, 'timeline@example.com'));
    await db.insert(properties).values({ customerId: account.id, ...address });
    const opportunityId = await run({ type: 'opportunity.create', clientId, name: 'Theater' });
    const quoteId = await run({ type: 'quote.create', opportunityId });
    await run({ type: 'quote.save', quoteId, patch: { lines: [{ id: 'l1', kind: 'allowance', name: 'Screen allowance', quantity: 1, priceCents: 50_000, location: 'Theater' }] } });
    const list = await pm.get(`/api/proposals/proposals?quoteId=${quoteId}`);
    const fp = list.body.current.fingerprint;
    const owner = await loggedIn((await createUser({ email: 'release@example.test', role: 'admin' })).email);
    const presented = await owner.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint: fp, action: 'present' });
    expect(presented.status).toBe(201);
    expect(await picker()).toHaveLength(0);
    const accepted = await owner.post(`/api/proposals/proposals/${presented.body.publication.id}/accept`).send({ expectedFingerprint: fp, approverName: 'Sam Timeline', note: 'Approved by phone', acknowledgeOffline: true });
    expect(accepted.status).toBe(200);

    expect(await picker()).toEqual([expect.objectContaining({ clientName: 'Timeline Family', address: expect.stringContaining('12 Oak Street') })]);
  });
});
