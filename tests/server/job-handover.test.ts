import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import {
  auditLog, customers, invoices, jobBillingEvidence, jobHandovers, jobHandoverEvents,
  jobLifecycle, projects, properties, userPermissionOverrides, users,
} from '@shared/schema';
import { projects as lists, items } from '@shared/schema/projects';
import type { HandoverEvent } from '@shared/job-handover';
import { listOpenPunch } from '../../server/money/handover';
import { trackedInstallationConflict } from '../../server/money/installed';
import { loadMaterials, materialBasis } from '../../server/purchasing/fulfillment-data';
import { addDays, localDate } from '../../server/lifecycle/store';
import { getOperationsOwnerId } from '../../server/access/owner';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  await resetDb();
  delete process.env.PROTECH_OWNER_USER_ID;
});
afterEach(() => { delete process.env.PROTECH_OWNER_USER_ID; });

const today = localDate(), previous = addDays(today, -1), later = addDays(today, 3);
const trained = { kind: 'training', on: today, summary: 'Client switched sources and adjusted the volume.' } as const;
const programmed = { kind: 'programming', on: previous, summary: 'Checked the room controls and volume limit.' } as const;
const demonstration = { kind: 'handover', on: today, demonstration: 'Client used both remotes and switched sources.', usable: true } as const;
const step = (revision: number, event: HandoverEvent) => ({ revision, event, operationId: randomUUID() });

async function fixture() {
  const admin = await createUser({ email: 'owner@example.test', role: 'admin' });
  const manager = await createUser({ email: 'pm@example.test', name: 'Test Manager', role: 'project_manager' });
  const technician = await createUser({ email: 'tech@example.test', name: 'Test Technician', role: 'technician' });
  const [customer] = await db.insert(customers).values({ displayName: 'Example home' }).returning();
  const [property] = await db.insert(properties).values({ customerId: customer!.id, label: 'Home', address1: '10 Example' }).returning();
  const [job] = await db.insert(projects).values({ customerId: customer!.id, propertyId: property!.id, name: 'Example room' }).returning();
  const jobId = job!.id;
  const [list] = await db.insert(lists).values({ coreProjectId: jobId, name: 'Audio' }).returning();
  await db.insert(items).values({ projectId: list!.id, itemName: 'Streamer', qtyRequired: 1, installed: 'Yes', qtyInstalled: 1, serialMacIp: 'EXAMPLE001' });
  await db.insert(jobLifecycle).values({ jobId, installStart: previous, installEnd: today, crewUserIds: [technician.id] });
  const owner = await loggedIn(admin.email), pm = await loggedIn(manager.email), tech = await loggedIn(technician.email);
  const url = '/api/money/jobs/' + jobId + '/handover';
  const punch = { kind: 'punch', action: 'Adjust the trim', ownerId: technician.id, dueDate: later, blocking: false } as const;
  return { owner, admin, manager, technician, pm, tech, jobId, url, punch };
}

describe('physical completion and recovery', () => {
  it('keeps minor work assigned after usable handover, preserves service ownership separately and records final punch once', async () => {
    const { jobId, pm, tech, technician, url, punch } = await fixture();
    await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: previous });
    await tech.post(url).send(step(0, trained)).expect(200);
    await pm.post(url).send(step(1, programmed)).expect(200);
    const work = await pm.post(url).send(step(2, punch)).expect(200);
    const itemId = work.body.punch[0].id;
    const confirm = step(3, demonstration);
    await tech.post(url).send(confirm).expect(403);
    const sent = await Promise.all([pm.post(url).send(confirm), pm.post(url).send(confirm)]);
    expect(sent.map(r => r.status)).toEqual([200, 200]);
    expect(sent.map(r => r.body.replay).sort()).toEqual([false, true]);
    expect(sent[0]!.body).toMatchObject({ revision: 4, trainedOn: today, handoverOn: today, punchCompleteOn: null, supportOn: null });
    await pm.post(url).send({ ...confirm, event: { ...demonstration, demonstration: 'Different input' } }).expect(409);
    const [bill] = await db.select().from(jobBillingEvidence);
    expect(bill).toMatchObject({ firstInstallOn: previous, handoverOn: today, punchCompleteOn: null });
    expect(await listOpenPunch(db, technician.id)).toEqual([expect.objectContaining({
      id: itemId, owner: 'Test Technician', dueDate: later, jobId, action: punch.action, blocking: false,
    })]);
    await pm.post(url).send(step(4, { kind: 'punch_complete', on: today })).expect(409);
    await pm.post(url).send(step(4, { kind: 'support', owner: 'Service team', on: today })).expect(200);
    await tech.post(url).send(step(5, { kind: 'resolve', itemId, on: today, summary: 'Trim secured.' })).expect(200);
    await pm.post(url).send(step(6, { kind: 'punch_complete', on: today })).expect(200);
    expect((await db.select().from(jobBillingEvidence))[0]!).toMatchObject({ handoverOn: today, punchCompleteOn: today });
    expect(await listOpenPunch(db)).toEqual([]);
    const again = await pm.post(url).send(step(7, { ...punch, action: 'Tidy the labels' })).expect(200);
    expect(again.body).toMatchObject({ handoverOn: today, supportOn: today, punchCompleteOn: null });
    const reopen = step(8, { kind: 'reopen', ownerId: technician.id, reason: 'Tested the wrong room', dueDate: later });
    const reopened = await pm.post(url).send(reopen).expect(200);
    expect(reopened.body.punch).toContainEqual(expect.objectContaining({ action: 'Tested the wrong room', blocking: true }));
    expect((await db.select().from(jobBillingEvidence))[0]!.handoverOn).toBeNull();
    expect(await db.select().from(jobHandoverEvents)).toHaveLength(9);
    expect(await db.select().from(invoices)).toHaveLength(0);
  });

  it('requires fresh training, programming and handover after the installation property changes', async () => {
    const { pm, url, jobId, punch } = await fixture();
    await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: previous });
    await pm.post(url).send(step(0, programmed)).expect(200);
    await pm.post(url).send(step(1, trained)).expect(200);
    await pm.post(url).send(step(2, { kind: 'support', owner: 'Service desk', on: today })).expect(200);
    await pm.post(url).send(step(3, demonstration)).expect(200);
    const [job] = await db.select().from(projects).where(eq(projects.id, jobId));
    const [site] = await db.insert(properties).values({ customerId: job!.customerId!, label: 'Second', address1: '20 Example' }).returning();
    await db.update(projects).set({ propertyId: site!.id }).where(eq(projects.id, jobId));
    const moved = (await pm.get(url).expect(200)).body;
    expect(moved).toMatchObject({ trainedOn: null, programmedOn: null, supportOn: null, demonstration: null });
    expect(moved.blockers.join(' ')).toMatch(/property/);
    await pm.post(url).send(step(4, { kind: 'punch_complete', on: today })).expect(409);
    const reopened = await pm.post(url).send(step(4, {
      kind: 'reopen', ownerId: punch.ownerId, dueDate: later, reason: 'Check the new location',
    })).expect(200);
    await pm.post(url).send(step(5, { kind: 'resolve', itemId: reopened.body.punch[0].id, on: today, summary: 'Checked the equipment.' })).expect(200);
    await pm.post(url).send(step(6, demonstration)).expect(409);
  });

  it('gives recording rights to the actual daily attendees and scheduled room crew in order', async () => {
    const { tech, technician, jobId, url } = await fixture();
    const additional = await createUser({ email: 'othercrew@example.test', role: 'technician' });
    const other = await loggedIn(additional.email);
    const plan = { materials: [], goal: 'Train', leaveWhen: 'Complete', noMaterialsReason: 'No supplies', points: [], extraTests: [],
      skills: '', trade: '', contact: '', network: false, openWalls: false, commission: false };
    await db.execute(sql`insert into core.field_visits(job_id,room_key,room,phase,visit_date,crew_user_ids,plan,fingerprint)
      values(${jobId},'one','Room','programming',${today},array[${additional.id}::uuid],${JSON.stringify(plan)}::jsonb,'fixture')`);
    await tech.post(url).send(step(0, trained)).expect(403);
    expect((await other.get(url).expect(200)).body.access.submit).toBe(true);
    await other.post(url).send(step(0, trained)).expect(200);
    await db.execute(sql`insert into core.daily_report_days(job_id,report_date,attendee_ids)
      values(${jobId},${today},array[${technician.id}::uuid])`);
    await other.post(url).send(step(1, trained)).expect(403);
    await tech.post(url).send(step(1, trained)).expect(200);
  });

  it('requires physical custody for tracked quantities and blocks legacy installation edits', async () => {
    const { pm, url, jobId, punch } = await fixture();
    const [list] = await db.select().from(lists).where(eq(lists.coreProjectId, jobId));
    const [item] = await db.select().from(items).where(eq(items.projectId, list!.id));
    await db.update(items).set({ qtyRequired: 2 }).where(eq(items.id, item!.id));
    const [material] = await loadMaterials(db, { itemIds: [item!.id] });
    const basis = materialBasis(material!, null);
    await db.execute(sql`with room as (insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis)
      values(${list!.id},${item!.id},'Room','install',2,${basis.fingerprint}) returning id)
      insert into purchasing.custody(requirement_id,quantity,state) select id,1,'received' from room`);
    const path = url.replace('/handover','/closeout');
    const view = await pm.get(path).expect(200);
    expect(view.body.lines[0]).toMatchObject({ installed: 0, required: 2, tracked: true, done: false, hold: false });
    await pm.post(path + '/lines/' + item!.id + '/installed').send({ installed: true }).expect(409);
    expect((await pm.get(url).expect(200)).body.blockers.join(' ')).toMatch(/physical installation/);
    await db.execute(sql`update purchasing.custody set state='installed'`);
    expect(await trackedInstallationConflict(db, jobId, true)).toMatch(/remaining/);
    await pm.post(url).send(step(0, punch)).expect(200);
    expect(await trackedInstallationConflict(db, jobId, false)).toMatch(/remaining/);
    expect(await trackedInstallationConflict(db, jobId, true)).toBeNull();
    await db.execute(sql`update purchasing.custody set quantity=2`);
    expect((await pm.get(path).expect(200)).body.lines[0]).toMatchObject({ installed: 2, done: true });
    await db.update(items).set({ itemName: 'A different product' }).where(eq(items.id, item!.id));
    expect(await trackedInstallationConflict(db, jobId, true)).toMatch(/allocation/);
  });

  it('rejects scheduled, untrained, unprogrammed or blocked completion and keeps the recovery owner', async () => {
    const { pm, url, punch, jobId, manager, technician } = await fixture();
    expect((await pm.post(url).send(step(0, demonstration)).expect(409)).body.error).toMatch(/training/);
    await pm.post(url).send(step(0, trained)).expect(200);
    await pm.post(url).send(step(1, programmed)).expect(200);
    await pm.post(url).send(step(2, demonstration)).expect(409);
    await db.insert(jobBillingEvidence).values({ jobId, installCanceledOn: previous });
    await pm.post(url).send(step(2, demonstration)).expect(409);
    await db.update(jobBillingEvidence).set({ firstInstallOn: previous, installCanceledOn: null });
    await pm.post(url).send(step(2, { ...demonstration, on: later })).expect(400);
    await pm.post(url).send(step(2, { ...demonstration, on: previous })).expect(409);
    await pm.post(url).send({ ...step(2, demonstration), event: { ...demonstration, usable: false } }).expect(400);
    await pm.post(url).send(step(2, { ...punch, ownerId: randomUUID() })).expect(400);
    await pm.post(url).send(step(2, { ...punch, dueDate: '' })).expect(400);
    const held = await pm.post(url).send(step(2, { ...punch, blocking: true })).expect(200);
    const itemId = held.body.punch[0].id;
    await pm.post(url).send(step(3, demonstration)).expect(409);
    await pm.post(url).send(step(3, { ...punch, itemId, blocking: false })).expect(409);
    await pm.post(url).send(step(3, { ...punch, itemId, ownerId: manager.id, blocking: true })).expect(200);
    expect(await listOpenPunch(db, technician.id)).toHaveLength(0);
    expect(await listOpenPunch(db, manager.id)).toHaveLength(1);
    await pm.post(url).send(step(3, { kind: 'resolve', itemId, on: today, summary: 'Worked after retest' })).expect(409);
    await pm.post(url).send(step(4, { kind: 'resolve', itemId: randomUUID(), on: today, summary: 'Worked after retest' })).expect(404);
    expect((await db.select().from(jobHandovers))[0]!).toMatchObject({ revision: 4, handoverOn: null });
    expect((await db.select().from(jobBillingEvidence))[0]!.handoverOn).toBeNull();
  });

  it('H25 keeps an unusable installation open on the scheduled last day and requires owned recovery and retest', async () => {
    const { pm, jobId, url, technician, punch } = await fixture();
    await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: previous });
    await pm.post(url).send(step(0, programmed)).expect(200);
    await pm.post(url).send(step(1, trained)).expect(200);
    const recovery = { ...punch, blocking: true, action: 'Repair the display and test switching' };
    await pm.post(url).send(step(2, { ...recovery, ownerId: '' })).expect(400);
    await pm.post(url).send(step(2, { ...recovery, dueDate: '' })).expect(400);
    const reported = await pm.post(url).send(step(2, recovery)).expect(200);
    expect(reported.body).toMatchObject({ handoverOn: null, punchCompleteOn: null, punch: [
      { blocking: true, ownerId: technician.id, dueDate: later, resolvedOn: null },
    ] });
    expect(await listOpenPunch(db, technician.id)).toMatchObject([{ action: recovery.action, blocking: true }]);
    await pm.post(url).send(step(3, demonstration)).expect(409);
    await pm.post(url).send(step(3, { kind: 'punch_complete', on: today })).expect(409);
    expect((await db.select().from(jobBillingEvidence))[0]).toMatchObject({ handoverOn: null, punchCompleteOn: null });
    expect(await db.select().from(invoices)).toHaveLength(0);
    await pm.post(url).send(step(3, {
      kind: 'resolve', itemId: reported.body.punch[0].id, on: today, summary: 'Repaired the display and retested both inputs',
    })).expect(200);
    expect((await pm.get(url).expect(200)).body.handoverOn).toBeNull();
    await pm.post(url).send(step(4, demonstration)).expect(200);
  });

  it('requires active recovery ownership and will not backdate handover to precede the repair', async () => {
    const { jobId, manager, technician, pm, url, punch } = await fixture();
    await db.insert(jobBillingEvidence).values({ jobId, firstInstallOn: previous });
    await pm.post(url).send(step(0, programmed)).expect(200);
    await pm.post(url).send(step(1, { ...trained, on: previous })).expect(200);
    const task = await pm.post(url).send(step(2, punch)).expect(200);
    await db.update(users).set({ isActive: false }).where(eq(users.id, technician.id));
    expect((await pm.post(url).send(step(3, demonstration)).expect(409)).body.error).toMatch(/Reassign/);
    const itemId = task.body.punch[0].id;
    await pm.post(url).send(step(3, { ...punch, itemId, blocking: true, ownerId: manager.id })).expect(200);
    await pm.post(url).send(step(4, { kind: 'resolve', itemId, on: today, summary: 'Repaired and verified.' })).expect(200);
    await pm.post(url).send(step(5, { ...demonstration, on: previous })).expect(409);
    await pm.post(url).send(step(5, demonstration)).expect(200);
  });

  it('checks role, source scopes and session proof through MCP and HTTP, auditing accepted coordination only', async () => {
    const { owner, pm, manager, jobId, punch, tech, url } = await fixture();
    const token = async (scopes: string[]) => (await owner.post('/api/admin/tokens').send({
      name: 'Coordination', userId: manager.id, scopes,
    }).expect(201)).body.token;
    const read = await token(['projects:read', 'crm:read']);
    const write = await token(['projects:write', 'crm:read']);
    const scoped = await token(['projects:write']);
    const asBot = (bearer: string, name: string, input: object) => request(app).post('/api/agent/tools/' + name)
      .set('Authorization', 'Bearer ' + bearer).send(input);
    const input = { jobId, ...step(0, punch) };
    await asBot(scoped, 'job_handover', { jobId }).expect(403);
    await asBot(read, 'job_coordinate_handover', input).expect(403);
    await asBot(write, 'job_coordinate_handover', { ...input, event: trained }).expect(400);
    await asBot(write, 'job_coordinate_handover', { ...input, invoice: true }).expect(400);
    await asBot(write, 'job_coordinate_handover', input).expect(200);
    await request(app).post(url).set('Authorization', 'Bearer ' + write).send(step(1, demonstration)).expect(400);
    const response = await request(app).post('/mcp').set('Authorization', 'Bearer ' + read).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'job_handover', arguments: { jobId } } });
    const result = JSON.parse(response.body.result.content[0].text);
    expect(result).toMatchObject({ revision: 1, punch: [{ action: punch.action }], history: [{ bot: true }] });
    expect(JSON.stringify(result)).not.toMatch(/Cents|profit|token|password|payUrl|\/api\//i);
    const log = await db.select().from(auditLog).where(eq(auditLog.action, 'handover.punch'));
    expect(log).toMatchObject([{ actorKind: 'bot', after: { operationId: input.operationId, revision: 1 } }]);
    await pm.post(url).send(step(1, { kind: 'debrief', summary: 'Need better wall plates' })).expect(200);
    expect((await tech.get(url).expect(200)).body.debrief).toBe('Need better wall plates');
    for (const summary of ['Password: something', 'The supplier cost is 849', 'Visit www.example.test', 'The access token is private'])
      await pm.post(url).send(step(2, { kind: 'debrief', summary })).expect(400);
  });
});

describe('explicit owner identity', () => {
  it('fails closed on ambiguous, disabled, malformed or underprivileged owners', async () => {
    const { admin, owner, jobId, manager } = await fixture();
    const url = '/api/money/jobs/' + jobId + '/profitability';
    expect(await getOperationsOwnerId(db)).toBe(admin.id);
    const other = await createUser({ role: 'admin', email: 'other@example.test' });
    const otherAdmin = await loggedIn(other.email);
    expect(await getOperationsOwnerId(db)).toBeNull();
    await owner.get(url).expect(403);
    process.env.PROTECH_OWNER_USER_ID = 'invalid-setting';
    expect(await getOperationsOwnerId(db)).toBeNull();
    process.env.PROTECH_OWNER_USER_ID = manager.id;
    await db.insert(userPermissionOverrides).values({ userId: manager.id, module: 'balances', level: 'manage' });
    expect(await getOperationsOwnerId(db)).toBeNull();
    process.env.PROTECH_OWNER_USER_ID = admin.id;
    expect(await getOperationsOwnerId(db)).toBe(admin.id);
    await owner.get(url).expect(200);
    await otherAdmin.get(url).expect(403);
    const inactive = await createUser({ role: 'admin', active: false, email: 'former@example.test' });
    process.env.PROTECH_OWNER_USER_ID = inactive.id;
    expect(await getOperationsOwnerId(db)).toBeNull();
  });
});
