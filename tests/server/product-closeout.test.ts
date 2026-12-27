import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { productCheckHold } from '@shared/product-checks';
import { customers, invoices, jobBillingEvidence, projects as jobs, properties, userPermissionOverrides } from '@shared/schema';
import { featureSettings, items, projects } from '@shared/schema/projects';
import { addDays, localDate } from '../../server/lifecycle/store';
import { getCloseout, mark, saveCloseout } from '../../server/money/closeout';
import { issue } from '../../server/money/invoices';
import { createMilestoneSchedule, milestoneEvidence, requireEarned } from '../../server/money/milestones';
import { loadJob } from '../../server/purchasing/context';
import { loadMaterials, materialBasis, roomRecords } from '../../server/purchasing/fulfillment-data';
import { checkFields, latestProductChecks } from '../../server/purchasing/product-check-data';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => { await resetDb(); });
const today = localDate();
const checkPath = '/api/inventory/staging/check';

async function fixture() {
  const admin = await createUser({ role: 'admin', email: 'owner@example.test' });
  const pm = await createUser({ role: 'project_manager', email: 'manager@example.test' });
  const tech = await createUser({ role: 'technician', email: 'tech@example.test' });
  const owner = await loggedIn(admin.email), manager = await loggedIn(pm.email), worker = await loggedIn(tech.email);
  await db.insert(featureSettings).values({ id: 'inventory_app', enabled: true });
  const [client] = await db.insert(customers).values({ displayName: 'Example home' }).returning();
  const [site] = await db.insert(properties).values({ customerId: client!.id, label: 'House', address1: '10 Example' }).returning();
  const [job] = await db.insert(jobs).values({
    name: 'Outdoor audio', customerId: client!.id, propertyId: site!.id, priceCents: 100_000, dtoolsStage: 'Deposit Paid',
  }).returning();
  const jobId = job!.id;
  const [list] = await db.insert(projects).values({ coreProjectId: jobId, name: 'Outdoor audio' }).returning();
  const projectId = list!.id;
  const [patio, deck] = await db.insert(items).values(['Patio', 'Deck'].map(location => ({
    projectId, location, itemName: 'Outdoor speaker', qtyRequired: 1, qtyOrdered: 1, lastUpdatedStatus1: 'Ordered',
  }))).returning();
  const itemId = patio!.id;
  const check = async () => {
    const [material] = await loadMaterials(db, { itemIds: [itemId] });
    const latest = (await latestProductChecks(db, [itemId])).get(itemId);
    const version = checkFields((await loadJob(db, projectId))!, material!, latest, await roomRecords(db, [itemId])).checkVersion;
    return { projectId, itemId, eventId: randomUUID(), version };
  };
  async function flag() {
    const event = await check();
    await manager.post(checkPath).send({
      ...event, action: 'flag', kind: 'finish', expected: 'White', observed: 'Graphite',
      proof: 'Finish card 204', dueOn: addDays(today, 2),
    }).expect(200);
    return async (originalLabelCorrection?: string) => {
      await manager.post(checkPath).send({
        ...await check(), action: 'verify', checkId: event.eventId, confirmed: 'White', proof: 'Verified replacement label',
      }).expect(originalLabelCorrection ? 409 : 200);
      if (originalLabelCorrection) await owner.post(checkPath).send({
        ...await check(), action: 'dismiss', checkId: event.eventId, proof: originalLabelCorrection,
      }).expect(200);
    };
  }
  const base = '/api/money/jobs/' + jobId;
  const install = (id = itemId) => base + '/closeout/lines/' + id + '/installed';
  const closeout = async () => (await owner.get(base + '/closeout').expect(200)).body;
  const event = (revision: number, action: object) => manager.post(base + '/handover')
    .send({ revision, operationId: randomUUID(), event: action });
  return { owner, manager, worker, tech, jobId, customerId: client!.id, projectId, itemId, other: deck!.id, base, flag, install, closeout, event };
}

it('holds the exact unallocated item at closeout without exposing review evidence or stopping the other room', async () => {
  const f = await fixture();
  const clear = await f.flag();
  const token = (await f.owner.post('/api/admin/tokens').send({
    name: 'Technician', userId: f.tech.id, scopes: ['crm:read', 'projects:write'],
  }).expect(201)).body.token;
  await request(app).post(f.install()).set('Authorization', 'Bearer ' + token).send({ installed: true }).expect(403);
  const rejected = await f.worker.post(f.install()).send({ installed: true }).expect(409);
  expect(rejected.body).toMatchObject({ code: 'product_check', error: productCheckHold });
  await f.manager.post(f.install()).send({}).expect(409);
  await db.insert(userPermissionOverrides).values({ userId: f.tech.id, module: 'inventory', level: 'none' });
  const updated = await f.worker.post(f.install(f.other)).send({ installed: true }).expect(200);
  const field = await f.worker.get(f.base + '/closeout').expect(200);
  for (const response of [updated, field]) {
    expect(response.body.lines).toContainEqual(expect.objectContaining({ id: f.itemId, hold: true, productCheckOpen: true }));
    expect(response.text).not.toContain(f.projectId);
    expect(response.text).not.toMatch(/checkProjectId|Graphite|Finish card|inputHash/);
  }
  const view = await f.closeout();
  expect(view.lines).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: f.itemId, tracked: false, hold: true, done: false, installed: 0, productCheckOpen: true, checkProjectId: f.projectId }),
    expect.objectContaining({ id: f.other, tracked: false, hold: false, done: true, installed: 1 }),
  ]));
  const bot = await request(app).post('/api/agent/tools/money_job_closeout').set('Authorization', 'Bearer ' + token)
    .send({ jobId: f.jobId }).expect(200);
  expect(bot.body.result).toMatchObject({ installed: 1, total: 2, outstanding: [{ id: f.itemId, hold: true, productCheckOpen: true, done: false }] });
  expect(bot.body.result.outstanding[0]).not.toHaveProperty('checkProjectId');
  expect(JSON.stringify(bot.body.result)).not.toContain(f.projectId);
  expect(JSON.stringify([view, bot.body])).not.toMatch(/Graphite|Finish card|inputHash/);
  expect(bot.body.result).not.toHaveProperty('finalInvoiceState');
  await clear();
  await f.worker.post(f.install()).send({ installed: true }).expect(200);
  expect(JSON.stringify((await f.closeout()).lines)).not.toContain('checkProjectId');
});

it('rechecks existing installations at handover and before earning the final installment, keeping unrelated minor punch work', async () => {
  const f = await fixture();
  const { milestones } = await createMilestoneSchedule(db, f.jobId, {
    terms: 'standard', acceptedOn: addDays(today, -4), userId: null,
  });
  const final = milestones.find(m => m.trigger === 'substantial_completion')!;
  const progress = milestones.find(m => m.trigger === 'first_install_day')!;
  await db.insert(jobBillingEvidence).values({ jobId: f.jobId, firstInstallOn: today });
  for (const id of [f.itemId, f.other]) await f.worker.post(f.install(id)).send({ installed: true }).expect(200);
  await f.event(0, { kind: 'training', on: today, summary: 'Client demonstrated both remotes.' }).expect(200);
  await f.event(1, { kind: 'programming', on: today, summary: 'Programmed and verified both sources.' }).expect(200);
  await f.event(2, { kind: 'punch', action: 'Tidy the trim', blocking: false, ownerId: f.tech.id, dueDate: addDays(today, 3) }).expect(200);
  const handover = { kind: 'handover', on: today, demonstration: 'Client switched sources in both rooms.', usable: true };
  const clear = await f.flag();
  const rejected = await f.event(3, handover).expect(409);
  expect(rejected.body).toMatchObject({ code: 'handover_blocked', error: expect.stringContaining(productCheckHold) });
  await clear();
  await f.event(3, handover).expect(200);
  expect((await milestoneEvidence(db, final)).date).toBe(today);
  const reviewed = mark({ userId: null, name: 'Test manager' });
  await saveCloseout(db, f.jobId, { guideMadeAt: reviewed, planDecision: { ...reviewed, decision: 'declined' } });
  const history = await getCloseout(db, f.jobId);
  expect(history.registerSynced).toBeTruthy();

  const resolve = await f.flag();
  const view = await f.closeout();
  expect(view.lines).toContainEqual(expect.objectContaining({ id: f.itemId, installed: 1, hold: true, done: false, checkProjectId: f.projectId }));
  for (const key of ['register', 'guide']) {
    expect(view.steps).toContainEqual(expect.objectContaining({ key, done: false, detail: productCheckHold }));
  }
  expect(view.steps).toContainEqual(expect.objectContaining({ key: 'plan', done: true }));
  expect(await getCloseout(db, f.jobId)).toEqual(history);
  expect(view.finalEligible).toBe(false);
  expect((await milestoneEvidence(db, progress)).date).toBe(today);
  await expect(requireEarned(db, final)).rejects.toMatchObject({ code: 'milestone_unearned' });
  expect((await db.select().from(jobBillingEvidence))[0]).toMatchObject({ firstInstallOn: today, handoverOn: today, punchCompleteOn: null });
  expect((await db.select().from(items).where(eq(items.id, f.itemId)))[0]).toMatchObject({ installed: 'Yes', qtyInstalled: 1 });
  await resolve();
  const restored = await f.closeout();
  expect(restored.finalEligible).toBe(true);
  for (const key of ['register', 'guide', 'plan'])
    expect(restored.steps).toContainEqual(expect.objectContaining({ key, done: true }));
  expect(await db.select().from(invoices)).toHaveLength(0);

  // A later flag must leave an existing invoice and its delivery status alone.
  const { invoice } = await issue(db, {
    sourceKey: 'synthetic:final', kind: 'final', jobId: f.jobId, customerId: f.customerId,
    milestoneId: final.id, label: final.label, amountCents: final.amountCents, dispatch: false,
  });
  await f.flag();
  const issued = await f.closeout();
  expect(issued).toMatchObject({ finalEligible: false, finalMilestone: { id: final.id, state: 'Issued, awaiting delivery' } });
  expect(issued.steps).toContainEqual(expect.objectContaining({ key: 'final_invoice', done: true }));
  expect(await db.select().from(invoices)).toEqual([invoice]);
});

it('allows correction of an earlier observation and keeps a reassigned line held only on its current job', async () => {
  const f = await fixture();
  await f.worker.post(f.install()).send({ installed: true }).expect(200);
  await f.flag();
  await f.worker.post(f.install()).send({ installed: false }).expect(200);
  const [item] = await db.select().from(items).where(eq(items.id, f.itemId));
  expect(item).toMatchObject({ qtyInstalled: 0, installed: 'No' });
  await f.worker.post(f.install()).send({ installed: true }).expect(409);
  const [next] = await db.insert(jobs).values({ name: 'Different home', dtoolsStage: 'Deposit Paid' }).returning();
  await db.update(projects).set({ coreProjectId: next!.id }).where(eq(projects.id, f.projectId));
  await f.worker.post(f.install()).send({ installed: false }).expect(404);
  expect((await f.closeout()).lines).toEqual([]);
  await f.worker.post(f.install().replace(f.jobId, next!.id)).send({ installed: true }).expect(409);
  const nextView = (await f.manager.get('/api/money/jobs/' + next!.id + '/closeout').expect(200)).body;
  expect(nextView.lines).toContainEqual(expect.objectContaining({ id: f.itemId, hold: true, checkProjectId: f.projectId }));
  expect(JSON.stringify(nextView)).not.toMatch(/Graphite|Finish card|inputHash/);
});

it('keeps warehouse proof authoritative on tracked lines and keeps ordinary custody holds distinct', async () => {
  const f = await fixture();
  const [material] = await loadMaterials(db, { itemIds: [f.itemId] });
  const basis = materialBasis(material!, null).fingerprint;
  await db.execute(sql`with room as (insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis)
    values(${f.projectId},${f.itemId},'Patio','install',1,${basis}) returning id)
    insert into purchasing.custody(requirement_id,quantity,state) select id,1,'installed' from room`);
  const clear = await f.flag();
  expect((await f.closeout()).lines).toContainEqual(expect.objectContaining({
    id: f.itemId, tracked: true, installed: 1, done: false, hold: true, checkProjectId: f.projectId,
  }));
  await f.worker.post(f.install()).send({ installed: false }).expect(409);
  await clear('Owner inspected the installed unit and corrected the mistaken finish card.');
  expect((await f.closeout()).lines).toContainEqual(expect.objectContaining({ id: f.itemId, tracked: true, installed: 1, done: true }));
  await db.update(items).set({ itemName: 'Revised speaker' }).where(eq(items.id, f.itemId));
  const revised = (await f.closeout()).lines;
  expect(revised).toContainEqual(expect.objectContaining({ id: f.itemId, tracked: true, hold: true, done: false }));
  expect(JSON.stringify(revised)).not.toContain('checkProjectId');
});
