import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { customers, matchReviews, projects, properties } from '@shared/schema';
import { items, projects as lists } from '@shared/schema/projects';
import { jobLinkReviewSource } from '@shared/job-links';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

beforeEach(async () => { await resetDb(); });

async function pair() {
  const [c] = await db.insert(customers).values({ displayName: 'Morgan Hill' }).returning();
  const [site] = await db.insert(properties).values({
    customerId: c.id, address1: '12 Example Lane', address2: 'Unit 4', city: 'Philadelphia', state: 'PA', postalCode: '19103',
  }).returning();
  const address = '12 Example Lane, Unit 4, Philadelphia, PA 19103';
  const name = 'Maple House', number = 'P-420', dtoolsId = 'dt-420';
  const [job] = await db.insert(projects).values({
    name, number, dtoolsId, customerId: c.id, propertyId: site.id, dtoolsStage: 'Installation',
  }).returning();
  const values = { name, dtoolsProjectNumber: number, dtoolsProjectId: dtoolsId, clientName: c.displayName,
    siteAddress: address, notes: 'private test information', wifiCurrentPassword: 'secret fixture' };
  const [list] = await db.insert(lists).values(values).returning();
  await db.insert(items).values({ projectId: list.id, itemName: 'Private test amplifier', qtyRequired: 2 });
  const pm = await loggedIn((await createUser({ role: 'project_manager', email: 'pm@example.test' })).email);
  const url = '/api/lifecycle/jobs/' + job.id + '/readiness';
  const read = async (user = pm) => (await user.get(url).expect(200)).body;
  const update = (change: Partial<typeof values> & { status?: string, coreProjectId?: string | null }) =>
    db.update(lists).set(change).where(eq(lists.id, list.id));
  return { job, list, values, read, update, address };
}

it('surfaces one exact unlinked list without applying it, exposing list contents, or clearing readiness', async () => {
  const { job, list, read, address } = await pair();
  const expected = { kind: 'review', listId: list.id, name: job.name, number: job.number, address, site: 'matches', entries: 1 };
  const r = await read();
  expect(r.materialsReview).toEqual(expected);
  expect(r).toMatchObject({ hasMaterialsList: false, ready: false, totals: { lines: 0 }, lines: [] });
  expect(r.blockers).toContain('No materials list is linked to this job.');
  expect(JSON.stringify(r)).not.toMatch(/secret fixture|Private test|private test information|dt-420/);
  const tech = await loggedIn((await createUser({ role: 'technician', email: 'team@example.test' })).email);
  expect(await read(tech)).not.toHaveProperty('materialsReview');
  const { mint } = await botTokens();
  const call = async (token: string) => {
    const res = await request(app).post('/mcp').set('Authorization', 'Bearer ' + token)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'job_readiness', arguments: { jobId: job.id } } }).expect(200);
    return JSON.parse(res.body.result.content[0].text);
  };
  const full = await mint(['crm:read', 'projects:read']);
  expect((await call(full)).materialsReview).toEqual(expected);
  const limited = await call(await mint(['crm:read']));
  expect(limited).not.toHaveProperty('materialsReview');
  expect(JSON.stringify(limited)).not.toContain(list.id);
  const mirrored = await request(app).post('/api/agent/tools/job_readiness').set('Authorization', 'Bearer ' + full)
    .send({ jobId: job.id }).expect(200);
  expect(mirrored.body.result.materialsReview).toEqual(expected);
  expect((await db.select().from(lists))[0].coreProjectId).toBeNull();
  expect(await db.select().from(matchReviews)).toHaveLength(0);
});

it('does not suggest a candidate across conflicting IDs, sites or customers or when the match has changed', async () => {
  const { job, list, values, update, read } = await pair();
  for (const change of [
    { dtoolsProjectId: 'another-id' }, { dtoolsProjectNumber: 'P-99' }, { name: 'A different property' },
    { siteAddress: '12 Example Lane, Unit 5, Philadelphia, PA 19103' }, { clientName: 'Someone Else' },
  ]) {
    await update({ ...values, ...change });
    const r = await read();
    expect(r.materialsReview).toEqual({ kind: 'conflict' });
    expect(JSON.stringify(r)).not.toContain(list.id);
  }
  await update({ ...values, status: 'On Hold' });
  expect((await read()).materialsReview).toEqual({ kind: 'held' });
  await update({ status: 'Complete' });
  expect((await read()).materialsReview).toEqual({ kind: 'closed' });
  await update({ status: 'Active', siteAddress: '' });
  expect((await read()).materialsReview).toMatchObject({ kind: 'review', site: 'check' });
  await update({ coreProjectId: job.id });
  const linked = await read();
  expect(linked.hasMaterialsList).toBe(true);
  expect(linked).not.toHaveProperty('materialsReview');
});

it('never borrows a list from another job, repeats a dismissal or guesses between similar records', async () => {
  const { list, values, read, update } = await pair();
  const [other] = await db.insert(projects).values({ name: 'Other job', number: 'P-421', dtoolsId: 'dt-421' }).returning();
  await update({ coreProjectId: other.id });
  expect(await read()).not.toHaveProperty('materialsReview');
  await update({ coreProjectId: null });
  const [duplicate] = await db.insert(lists).values({ ...values, dtoolsProjectId: 'dt-extra' }).returning();
  expect((await read()).materialsReview).toEqual({ kind: 'ambiguous' });
  await db.delete(lists).where(eq(lists.id, duplicate.id));
  await db.update(projects).set({ number: values.dtoolsProjectNumber }).where(eq(projects.id, other.id));
  expect((await read()).materialsReview).toEqual({ kind: 'ambiguous' });
  await db.update(projects).set({ number: 'P-421' }).where(eq(projects.id, other.id));
  await db.insert(matchReviews).values({
    source: jobLinkReviewSource('projects'), sourceRef: list.id, label: 'Do not connect', reason: 'manual',
    status: 'dismissed', outcome: 'unlinked',
  });
  expect(await read()).not.toHaveProperty('materialsReview');
});

it('never guesses from the name alone or treats a blank or different project ID as a match', async () => {
  const { update, read, job } = await pair();
  await update({ dtoolsProjectId: '', dtoolsProjectNumber: '' });
  expect(await read()).not.toHaveProperty('materialsReview');
  await update({ dtoolsProjectNumber: job.number! });
  expect((await read()).materialsReview).toEqual({ kind: 'conflict' });
  await db.update(projects).set({ dtoolsId: null }).where(eq(projects.id, job.id));
  expect(await read()).not.toHaveProperty('materialsReview');
});
