import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import {
  auditLog,
  contacts,
  customers,
  jobCloseout,
  jobLogins,
  projects,
  properties,
  serviceSites,
  siteEquipment,
  timelineEvents,
} from '@shared/schema';
import * as P from '@shared/schema/projects';
import { projects as tcProjects, timeEntries, users as workers } from '@shared/schema/timeclock';
import { loadPrincipal } from '../../server/access/permissions';
import { addDays, localDate } from '../../server/lifecycle/store';
import { portalFor } from '../../server/proposals/portal/tokens';
import { guideLabel, publicGuideLink } from '../../server/service/guide-safety';
import { prepareServiceHandover } from '../../server/service/owner-guide';
import { personalCalls } from '../../server/service/personal-calls';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture(serialMacIp: string | null = 'SN A123;SN B456;SN C789') {
  const owner = await createUser({ email: 'owner@example.com', role: 'admin' });
  const manager = await createUser({ email: 'manager@example.com', role: 'project_manager' });
  const tech = await createUser({ email: 'field@example.com', role: 'technician' });
  const admin = await loggedIn(owner.email),
    pm = await loggedIn(manager.email),
    field = await loggedIn(tech.email);
  const [client] = await db
    .insert(customers)
    .values({ displayName: 'Sample Theater', mobile: '215-555-0154' })
    .returning();
  const [property] = await db
    .insert(properties)
    .values({ customerId: client!.id, address1: 'Example Street' })
    .returning();
  const [job] = await db
    .insert(projects)
    .values({ customerId: client!.id, propertyId: property!.id, name: 'New media room', number: 'S-202' })
    .returning();
  const jobId = job!.id;
  const [list] = await db.insert(P.projects).values({ name: 'Equipment', coreProjectId: jobId }).returning();
  const [line] = await db
    .insert(P.items)
    .values([
      {
        projectId: list!.id,
        itemName: 'Room amplifier',
        modelPartSku: 'AV-101',
        location: 'Family room',
        qtyRequired: 3,
        qtyInstalled: 3,
        installed: 'Yes',
        serialMacIp,
        costPerUnit: '999.99',
      },
      { projectId: list!.id, itemName: 'Uninstalled item', qtyRequired: 2, installed: 'No' },
      {
        projectId: list!.id,
        itemName: 'Returned item',
        qtyRequired: 1,
        installed: 'Yes',
        lastUpdatedStatus1: 'Returned',
      },
    ])
    .returning();
  const date = addDays(localDate(), -200);
  await db.execute(sql`insert into core.job_handovers(job_id,trained_on,training_summary,programmed_on,programming_summary,
    handover_on,demonstration,accepted_by,support_owner,support_on)
    values(${jobId},${date},'Restricted field notes',${date},'Staff only',${date},'Documents privately recorded','Sample',
      'Service coordinator',${date})`);
  await db.execute(sql`insert into core.job_handover_events(job_id,revision,operation_id,fingerprint,actor_id,actor_name,via,event,detail)
    select j.id,ev.n,gen_random_uuid(),'test',gen_random_uuid(),'Test','session',ev.kind,
      jsonb_build_object('site',jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
    from core.projects j cross join (values (1,'programming'),(2,'training'),(3,'handover'),(4,'support')) ev(n,kind)
    where j.id=${jobId}`);
  const handover = await prepareServiceHandover(db, jobId, manager.id);
  expect(handover.hold).toBeNull();
  const siteId = handover.siteId!;
  const site = '/api/service/sites/' + siteId;
  const guide = '/api/service/guides/' + jobId;
  const preview = '/api/money/jobs/' + jobId + '/closeout/guide';
  const provider = {
    action: 'verify',
    expectedId: null,
    phone: '215-555-0133',
    requestUrl: 'https://example.com/request',
    sourceRef: 'Provider case 123',
    verifiedOn: localDate(),
    validThrough: addDays(localDate(), 30),
    confirmed24Hours: true,
  };
  const units = async () => (await admin.get(site).expect(200)).body.equipment as (typeof siteEquipment.$inferSelect)[];
  const details = async () => (await pm.get(guide).expect(200)).body;
  const ticket = async () =>
    (
      await field
        .post('/api/service/tickets')
        .send({ title: 'Audio cuts out', customerId: client!.id, siteId, jobId })
        .expect(201)
    ).body;
  const token = async (userId: string, scopes: string[]) =>
    (await admin.post('/api/admin/tokens').send({ name: 'Fixture', userId, scopes }).expect(201)).body.token;
  return {
    owner,
    manager,
    tech,
    admin,
    pm,
    field,
    client: client!,
    siteId,
    site,
    jobId,
    line: line!,
    guide,
    preview,
    provider,
    units,
    details,
    ticket,
    token,
  };
}

async function rpc(token: string, method: string, params: object = {}) {
  const r = await request(app)
    .post('/mcp')
    .set('Authorization', 'Bearer ' + token)
    .set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params })
    .expect(200);
  const v = r.body.result;
  return !v || v.isError
    ? null
    : method === 'tools/list'
      ? v.tools.map((t: { name: string }) => t.name)
      : JSON.parse(v.content[0].text);
}
const call = (token: string, name: string, args: object = {}) => rpc(token, 'tools/call', { name, arguments: args });

it('keeps collecting missing identifiers after an inline warranty edit and rejects a stale clear', async () => {
  const f = await fixture(null);
  const [first, second] = await f.units();
  expect(first!.serial).toBeNull();
  const path = f.site + '/equipment/' + first!.id;
  const expectedUpdatedAt = first!.updatedAt;
  await f.field.patch(path).send({ expectedUpdatedAt, warrantyUntil: '2029-01-08' }).expect(200);
  await f.field.patch(path).send({ expectedUpdatedAt, warrantyUntil: null }).expect(409);
  const edit = await f.token(f.tech.id, ['service:write']);
  const result = await call(edit, 'service_equipment_update', {
    siteId: f.siteId,
    equipmentId: second!.id,
    expectedUpdatedAt: second!.updatedAt,
    warrantyUntil: '2029-02-10',
  });
  expect(result.warrantyUntil).toBe('2029-02-10');
  await db.update(P.items).set({ serialMacIp: 'SN A123;SN B456;SN C789' }).where(eq(P.items.id, f.line.id));
  await prepareServiceHandover(db, f.jobId, f.manager.id);
  expect(await f.units()).toMatchObject([
    { id: first!.id, serial: 'A123', warrantyUntil: '2029-01-08' },
    { id: second!.id, serial: 'B456', warrantyUntil: '2029-02-10' },
    { serial: 'C789', warrantyUntil: null },
  ]);
});

it('preserves three actual units, shared source and per-unit changes across concurrent register updates', async () => {
  const f = await fixture();
  const [a, b, c] = await f.units();
  expect([a!.serial, b!.serial, c!.serial]).toEqual(['A123', 'B456', 'C789']);
  expect(new Set([a!.id, b!.id, c!.id]).size).toBe(3);
  await f.field
    .patch(f.site + '/equipment/' + c!.id)
    .send({ location: 'Library' })
    .expect(200);
  const unit = f.site + '/equipment/' + b!.id;
  await f.field
    .patch(unit)
    .send({
      location: 'Loft',
      serial: 'CUSTOM-123',
      configurationRef: 'Backup 123',
      guideTopic: 'music',
      notes: 'Private service note',
      warrantyUntil: '2029-05-01',
    })
    .expect(200);
  await f.field.patch(unit).send({ configurationRef: 'password: forbidden' }).expect(400);
  await f.field.patch(unit).send({ manualUrl: 'https://example.com/doc?token=x' }).expect(400);
  await Promise.all([1, 2].map(() => prepareServiceHandover(db, f.jobId, f.manager.id)));
  const list = await f.units();
  expect(list).toHaveLength(3);
  expect(list.map((d) => d.location).sort()).toEqual(['Family room', 'Library', 'Loft']);
  expect(list.find((d) => d.id === b!.id)).toMatchObject({
    location: 'Loft',
    serial: 'CUSTOM-123',
    configurationRef: 'Backup 123',
    guideTopic: 'music',
  });
  const result = await f.details();
  expect(result.guide.equipment).toHaveLength(3);
  expect(result.guide.equipment.find((e: { location: string }) => e.location === 'Loft').warrantyUntil).toBe(
    '2029-05-01',
  );
  expect(JSON.stringify(result.guide)).not.toMatch(/Backup|Private|CUSTOM|Returned|Uninstalled/);
  await db.update(P.items).set({ qtyInstalled: 1 }).where(eq(P.items.id, f.line.id));
  expect((await f.details()).guide.equipment).toHaveLength(1);
  await prepareServiceHandover(db, f.jobId, f.manager.id);
  expect(await f.units()).toHaveLength(1);
  await db.update(P.items).set({ qtyInstalled: 3 }).where(eq(P.items.id, f.line.id));
  await prepareServiceHandover(db, f.jobId, f.manager.id);
  expect((await f.units()).find((d) => d.id === b!.id)?.serial).toBe('CUSTOM-123');
  await db.update(P.items).set({ qtyInstalled: 0, installed: 'No' }).where(eq(P.items.id, f.line.id));
  expect((await f.details()).guide.equipment).toHaveLength(0);
});

it('uses only installed custody on tracked lines and keeps lot identities and successors across syncs', async () => {
  const f = await fixture();
  const requirement = async (room: string) =>
    String(
      (
        await db.execute(sql`insert into purchasing.room_requirements
    (project_id,item_id,room,phase,quantity,basis) values (${f.line.projectId},${f.line.id},${room},'install',1,'test') returning id`)
      ).rows[0]!.id,
    );
  const left = await requirement('Den'),
    right = await requirement('Porch');
  const sync = async () => expect((await prepareServiceHandover(db, f.jobId, f.owner.id)).hold).toBeNull();
  await sync();
  expect(await f.units()).toHaveLength(0);
  expect((await f.details()).guide.equipment).toHaveLength(0);
  const install = async (req: string, serial: string, replaces: string | null = null) => {
    const id = String(
      (
        await db.execute(sql`insert into purchasing.custody(requirement_id,state,serial,quantity,replaces_id)
      values (${req},'installed',${serial},1,${replaces}) returning id`)
      ).rows[0]!.id,
    );
    await db.execute(sql`insert into purchasing.custody_events
      (id,item_id,requirement_id,custody_id,action,actor_id,actor_name,source,input_hash,snapshot)
      values (gen_random_uuid(),${f.line.id},${req},${id},'install',${f.owner.id},'Test','fixture','test','{}')`);
    return id;
  };
  const old = await install(left, 'LEFT-001');
  await install(right, 'RIGHT-002');
  await sync();
  const initial = await f.units();
  expect(initial.map((d) => [d.location, d.serial, d.installedOn])).toEqual([
    ['Den', 'LEFT-001', localDate()],
    ['Porch', 'RIGHT-002', localDate()],
  ]);
  expect((await f.details()).guide.equipment).toHaveLength(2);
  await db.execute(sql`update purchasing.custody set state='damaged' where id=${old}`);
  expect((await f.details()).guide.equipment).toHaveLength(1);
  await install(left, 'LEFT-003', old);
  await sync();
  await sync();
  const updated = await f.units();
  expect(updated).toHaveLength(2);
  expect(updated[0]).toMatchObject({ serial: 'LEFT-003', replacesId: initial[0]!.id });
  expect(updated[1]!.id).toBe(initial[1]!.id);
  expect((await f.details()).guide.equipment).toHaveLength(2);
});

it('requires fresh training, service handoff and call proof after a property change', async () => {
  const f = await fixture();
  const [next] = await db.insert(properties).values({ customerId: f.client.id, address1: 'Second home' }).returning();
  await db.update(projects).set({ propertyId: next!.id }).where(eq(projects.id, f.jobId));
  expect(await f.details()).toMatchObject({
    siteId: null,
    handoverOn: null,
    supportOn: null,
    supportOwner: null,
    guide: { trainedOn: null, coverage: null },
  });
  expect((await f.admin.get('/api/service/check-ins')).body.calls).toHaveLength(0);
});

it('renders matching private web and PDF guides, verifies ProVision, records teach-back and gates a reviewed portal version', async () => {
  const f = await fixture();
  const [device] = await f.units();
  await db.insert(jobLogins).values({ jobId: f.jobId, label: 'NEVER EXPORT', kind: 'wifi', sealed: 'private bytes' });
  await f.pm
    .patch(f.site + '/equipment/' + device!.id)
    .send({
      ip: '192.168.1.5',
      notes: 'Private notes',
      configurationRef: 'CFG-230',
      manualUrl: 'https://example.com/amp',
      guideTopic: 'music',
    })
    .expect(200);
  await f.field.get(f.guide).expect(403);
  await f.field.get(f.preview + '.pdf').expect(403);
  await f.pm.get(f.preview + '.pdf?secrets=1').expect(400);
  await f.field.post('/api/service/support-contact').send(f.provider).expect(403);
  for (const patch of [
    { confirmed24Hours: false },
    { phone: '1234' },
    { requestUrl: 'https://staff:login@example.com/secret' },
    { validThrough: addDays(localDate(), -1) },
  ])
    await f.pm
      .post('/api/service/support-contact')
      .send({ ...f.provider, ...patch })
      .expect(400);
  expect((await f.details()).guide.contact).toBeNull();
  const { token } = await portalFor(db, f.jobId, f.client.id, f.owner.id);
  const path = '/api/public/portal/' + token + '/guide';
  await request(app).get(path).expect(404);
  await f.pm.post('/api/service/support-contact').send(f.provider).expect(200);
  const review = async (action: object, status = 200) => {
    const current = await f.details();
    return f.pm
      .post(f.guide + '/review')
      .send({ version: current.version, revision: current.revision, ...action })
      .expect(status);
  };
  await review({ action: 'show', reviewed: true }, 409);
  await review({ action: 'demonstrated', on: localDate(), topics: ['music', 'general'] });
  await review({ action: 'received', on: localDate() });
  expect((await f.details()).receivedOn).toBe(localDate());
  await review({ action: 'show', reviewed: true });
  const visible = await request(app).get(path).expect(200);
  expect(visible.headers['cache-control']).toBe('no-store');
  expect(visible.headers['referrer-policy']).toBe('no-referrer');
  expect(visible.text).toBe((await f.pm.get(f.preview).expect(200)).text);
  const pdf = await request(app)
    .get(path + '.pdf')
    .expect(200);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(pdf.body), disableFontFace: true, verbosity: 0 }).promise;
  const pages = await Promise.all(
    Array.from({ length: doc.numPages }, async (_, i) =>
      (await (await doc.getPage(i + 1)).getTextContent()).items.map((v) => ('str' in v ? v.str : '')).join(' '),
    ),
  );
  for (const text of [visible.text, pages.join(' ')]) {
    expect(text).toContain('ProVision');
    expect(text).toContain('Room amplifier');
    expect(text).toContain('Play music');
    expect(text).toContain('example.com/amp');
    expect(text).toContain('example.com/request');
    expect(text).not.toMatch(
      /999\.99|NEVER EXPORT|private bytes|Private notes|192\.168|CFG-230|A123|Restricted field|Staff only|Service coordinator|password/i,
    );
  }
  await f.field
    .patch(f.site + '/equipment/' + device!.id)
    .send({ location: 'Studio' })
    .expect(200);
  await request(app).get(path).expect(404);
  expect((await f.details()).portal).toBe('stale');
  expect((await f.details()).receivedOn).toBeNull();
  await review({ action: 'show', reviewed: true });
  const beforeRotation = await f.details();
  const next = await portalFor(db, f.jobId, f.client.id, f.owner.id, { replace: true });
  const replacement = '/api/public/portal/' + next.token + '/guide';
  await request(app).get(path).expect(404);
  await request(app).get(replacement).expect(404);
  await review({ action: 'show', reviewed: true, version: beforeRotation.version }, 409);
  await review({ action: 'show', reviewed: true });
  await request(app).get(replacement).expect(200);
  await f.pm
    .post('/api/service/support-contact')
    .send({ action: 'withdraw', expectedId: (await f.details()).contactRevision })
    .expect(200);
  await request(app)
    .get(replacement + '.pdf')
    .expect(404);
  expect((await f.details()).guide.contact).toBeNull();
});

it('checks agreement property, active terms and decline separately from enrollment and support handoff', async () => {
  const f = await fixture();
  const [other] = await db.insert(serviceSites).values({ customerId: f.client.id, name: 'Other site' }).returning();
  const contract = async (site: string) =>
    db.execute(sql`insert into core.service_contracts(customer_id,site_id,family,tier,cadence,amount_cents,terms,acceptance,coverage,starts,ends)
    values(${f.client.id},${site},'support','priority','monthly',25000,'{}','accepted','active',${addDays(localDate(), -1)},${addDays(localDate(), 30)})`);
  await contract(other!.id);
  expect((await f.details()).guide.coverage).toBeNull();
  expect(await f.ticket()).toMatchObject({ coverage: 'review', agreement: null });
  await contract(f.siteId);
  expect((await f.details()).guide.coverage).toMatchObject({ tier: 'Priority' });
  await db
    .update(jobCloseout)
    .set({
      planDecision: { decision: 'declined', byId: f.manager.id, byName: 'Fixture', at: new Date().toISOString() },
    })
    .where(eq(jobCloseout.jobId, f.jobId));
  const decline = await f.details();
  expect((await f.ticket()).coverage).toBe('review');
  expect(decline).toMatchObject({ declined: true, supportOwner: 'Service coordinator', guide: { coverage: null } });
  expect(await f.units()).toHaveLength(3);
  const service = async () =>
    (await f.pm.get('/api/lifecycle/jobs/' + f.jobId).expect(200)).body.stages.find(
      (s: { key: string }) => s.key === 'service',
    );
  expect((await service()).done).toBe(true);
  await db.execute(sql`update core.job_handovers set support_owner=null,support_on=null where job_id=${f.jobId}`);
  expect((await service()).done).toBe(false);
  await db.execute(
    sql`update core.job_handovers set support_owner='Service coordinator',support_on=${localDate()} where job_id=${f.jobId}`,
  );
  expect((await f.field.get(f.site)).body.handovers[0]).toMatchObject({
    decision: 'declined',
    supportOwner: 'Service coordinator',
  });
});

it('schedules one calendar reminder for the owner, handles no answer, suppresses recent conversations, preserves open cases', async () => {
  const f = await fixture();
  const owner = (await loadPrincipal(db, f.owner.id))!;
  await db.execute(
    sql`update core.job_handovers set trained_on='2027-08-31',programmed_on='2027-08-31',handover_on='2027-08-31' where job_id=${f.jobId}`,
  );
  expect(await personalCalls(db, owner, '2028-02-28')).toHaveLength(0);
  expect(await personalCalls(db, owner, '2028-02-29')).toHaveLength(1);
  const day = addDays(localDate(), -200);
  await db.execute(
    sql`update core.job_handovers set trained_on=${day},programmed_on=${day},handover_on=${day} where job_id=${f.jobId}`,
  );
  const path = '/api/service/check-ins';
  await f.pm.get(path).expect(403);
  const today = async () =>
    (await f.admin.get('/api/today').expect(200)).body.cards.find(
      (card: { id: string }) => card.id === 'service-check-ins',
    );
  expect((await today()).count).toBe(1);
  expect((await today()).count).toBe(1);
  const call = (await f.admin.get(path)).body.calls[0];
  expect(call.system).toContain('Room amplifier');
  await db
    .insert(timelineEvents)
    .values({ customerId: f.client.id, kind: 'call', title: 'Missed call from 555', occurredAt: new Date() });
  expect((await today()).count).toBe(1);
  await db.insert(timelineEvents).values({
    customerId: f.client.id,
    kind: 'call',
    title: 'Incoming call from (215) 555-0123 (2 min)',
    sourceRef: 'justcall:call:fixture',
    occurredAt: new Date(),
  });
  expect(await today()).toBeUndefined();
  const issue = await f.ticket();
  expect((await today()).items[0].subtitle).toContain('Service follow-up');
  const input = {
    requestId: randomUUID(),
    lastEvent: null,
    handoverOn: day,
    handoverRevision: call.handoverRevision,
    outcome: 'no_answer',
    retryOn: addDays(localDate(), 1),
  };
  const url = path + '/' + f.jobId;
  await f.admin
    .post(url)
    .send({ ...input, handoverRevision: 99 })
    .expect(409);
  await f.admin
    .post(url)
    .send({ ...input, retryOn: undefined })
    .expect(400);
  const results = await Promise.all([f.admin.post(url).send(input), f.admin.post(url).send(input)]);
  expect(results.map((r) => r.body.duplicate).sort()).toEqual([false, true]);
  expect(await today()).toBeUndefined();
  expect(await personalCalls(db, owner, addDays(localDate(), 1))).toHaveLength(1);
  expect((await f.admin.get('/api/service/tickets/' + issue.id)).body.status).toBe('new');
  expect(await db.select().from(auditLog).where(eq(auditLog.action, 'checkin.recorded'))).toHaveLength(1);
});

it('routes a complaint at another property to service first without mixing equipment or coverage', async () => {
  const f = await fixture();
  const [other] = await db.insert(serviceSites).values({ customerId: f.client.id, name: 'Studio' }).returning();
  const ticket = (
    await f.field
      .post('/api/service/tickets')
      .send({ siteId: other!.id, title: 'Open complaint at studio' })
      .expect(201)
  ).body;
  await db.insert(siteEquipment).values({ siteId: other!.id, name: 'Unrelated speaker' });
  const due = async () => (await f.admin.get('/api/service/check-ins').expect(200)).body.calls[0];
  const current = await due();
  expect(current.issues).toEqual([{ id: ticket.id, title: ticket.title, number: ticket.number, otherSite: true }]);
  expect(current.system).not.toContain('Unrelated speaker');
  const owner = await f.token(f.owner.id, ['service:read', 'crm:read']);
  expect((await call(owner, 'service_personal_calls')).calls[0].issues).toEqual(current.issues);
  const cards = (await f.admin.get('/api/today')).body.cards;
  const item = cards.find((card: { id: string }) => card.id === 'service-check-ins').items[0];
  expect(item.badge).toBe('Service');
  expect(item.subtitle).toContain('Service follow-up');
  expect(item.subtitle).toContain('Other property');
  expect(item.subtitle).not.toContain('Personal call');
  expect((await f.details()).guide.coverage).toBeNull();
  await f.pm
    .patch('/api/service/tickets/' + ticket.id)
    .send({ status: 'resolved', resolution: 'Reconnected and tested playback' })
    .expect(200);
  expect((await due()).issues).toHaveLength(0);
});

it('requires an unambiguous owner, uses one primary contact, and retires a completed call', async () => {
  const f = await fixture();
  const path = '/api/service/check-ins';
  await db.update(customers).set({ mobile: null }).where(eq(customers.id, f.client.id));
  await db.insert(contacts).values({ customerId: f.client.id, name: 'Owner', mobile: '215-555-0141', isPrimary: true });
  expect((await f.admin.get(path).expect(200)).body.calls[0].phone).toBe('215-555-0141');
  const other = await createUser({ email: 'second-admin@example.com', role: 'admin' });
  const second = await loggedIn(other.email);
  await f.admin.get(path).expect(403);
  await second.get(path).expect(403);
  const configured = process.env.PROTECH_OWNER_USER_ID;
  try {
    process.env.PROTECH_OWNER_USER_ID = f.owner.id;
    await second.get(path).expect(403);
    const call = (await f.admin.get(path).expect(200)).body.calls[0];
    const outcome = {
      outcome: 'spoke',
      requestId: randomUUID(),
      lastEvent: null,
      handoverOn: call.handoverOn,
      handoverRevision: call.handoverRevision,
    };
    await f.admin
      .post(path + '/' + f.jobId)
      .send(outcome)
      .expect(200);
    expect((await f.admin.get(path).expect(200)).body.calls).toHaveLength(0);
    await f.admin
      .post(path + '/' + f.jobId)
      .send({ ...outcome, requestId: randomUUID() })
      .expect(409);
    expect((await f.admin.post(path + '/' + f.jobId).send(outcome)).body.duplicate).toBe(true);
  } finally {
    if (configured === undefined) delete process.env.PROTECH_OWNER_USER_ID;
    else process.env.PROTECH_OWNER_USER_ID = configured;
  }
});

it('keeps a single assigned case through replacement, installation, retest and any pending credit', async () => {
  const f = await fixture();
  const [device] = await f.units();
  const ticket = await f.ticket(),
    path = '/api/service/tickets/' + ticket.id;
  const close = { status: 'resolved', resolution: 'Retested sound in the room' };
  await f.field.patch(path).send({ status: 'resolved' }).expect(409);
  const action = (body: object, status = 200) =>
    f.field
      .post(path + '/returns')
      .send({ equipmentId: device!.id, ...body })
      .expect(status);
  await action({ action: 'start' }, 409);
  await f.field.patch(path).send({ assignedUserId: f.tech.id }).expect(200);
  const start = await action({ action: 'start' });
  await f.field.patch(path).send({ assignedUserId: null }).expect(409);
  const delivered = await action({ action: 'delivered', on: localDate(), expectedUpdatedAt: start.body.updatedAt });
  await f.field.patch(path).send(close).expect(409);
  await f.field.patch(path).send({ assignedUserId: null }).expect(409);
  expect((await f.pm.get(path)).body).toMatchObject({
    assignedUserId: f.tech.id,
    status: 'new',
    returns: [{ deliveredOn: localDate(), installedOn: null, retestedOn: null }],
  });
  await action(
    { action: 'retested', on: localDate(), evidence: 'Working sound', expectedUpdatedAt: delivered.body.updatedAt },
    409,
  );
  const installed = await action({
    action: 'installed',
    on: localDate(),
    name: 'New amplifier',
    serial: 'NEW-07',
    location: 'Studio',
    model: 'Amp v2',
    expectedUpdatedAt: delivered.body.updatedAt,
  });
  await prepareServiceHandover(db, f.jobId, f.owner.id);
  expect(await f.units()).toHaveLength(3);
  expect((await f.units()).find((d) => d.replacesId === device!.id)?.serial).toBe('NEW-07');
  expect(JSON.stringify((await f.details()).guide)).toContain('New amplifier');
  const retest = await action({
    action: 'retested',
    on: localDate(),
    evidence: 'Volume works from keypad',
    expectedUpdatedAt: installed.body.updatedAt,
  });
  await f.field.patch(path).send(close).expect(409);
  const pending = await f.pm
    .post(path + '/returns')
    .send({ equipmentId: device!.id, action: 'credit', credit: 'pending', expectedUpdatedAt: retest.body.updatedAt })
    .expect(200);
  await f.field.patch(path).send(close).expect(409);
  const credit = { action: 'credit', credit: 'received', expectedUpdatedAt: pending.body.updatedAt };
  await action(credit, 403);
  await f.pm
    .post(path + '/returns')
    .send({ equipmentId: device!.id, ...credit })
    .expect(200);
  await f.field.patch(path).send(close).expect(200);
  expect((await f.admin.get(path)).body.returns[0]).toMatchObject({
    serial: device!.serial,
    replacementSerial: 'NEW-07',
    credit: 'received',
  });
});

it.each(['covered', 'courtesy', 'billable'] as const)(
  'reconciles 20 minutes of remote help once with a single %s disposition',
  async (disposition) => {
    const f = await fixture();
    const ticket = await f.ticket(),
      path = '/api/service/tickets/' + ticket.id;
    await f.pm
      .patch(path)
      .send({ coverage: disposition === 'covered' ? 'covered' : 'billable' })
      .expect(200);
    const [project] = await db
      .insert(tcProjects)
      .values({ name: 'Fixture service', coreProjectId: f.jobId })
      .returning();
    const [worker] = await db
      .insert(workers)
      .values({ username: 'fixture', firstName: 'Test', lastName: 'Worker', role: 'technician', coreUserId: f.tech.id })
      .returning();
    const start = new Date(Date.now() - 3600_000);
    await db.insert(timeEntries).values({
      userId: worker!.id,
      projectId: project!.id,
      clockInTime: start,
      clockOutTime: new Date(start.getTime() + 1200_000),
      locationType: 'service-call',
    });
    const logged = (
      await f.field
        .post(path + '/logs')
        .send({ minutes: 20, kind: 'remote_fix', free: disposition === 'courtesy', workedOn: localDate(start) })
        .expect(201)
    ).body;
    expect(logged.timeMatches).toHaveLength(1);
    expect(logged.logs).toMatchObject([{ disposition }]);
    expect((await f.pm.post(path + '/billing/prepare').send({})).body.code).toBe(
      disposition === 'covered' ? 'not_billable' : 'time_review',
    );
    const { logId, entryId, minutes } = logged.timeMatches[0];
    const input = { logId, entryId, minutes, sameWork: true };
    await f.field
      .post(path + '/reconcile')
      .send(input)
      .expect(403);
    await f.pm
      .post(path + '/reconcile')
      .send(input)
      .expect(200);
    expect((await f.pm.post(path + '/reconcile').send(input)).body.duplicate).toBe(true);
    const reviewed = (await f.pm.get(path)).body;
    expect(reviewed.minutes).toMatchObject({
      logged: 20,
      timeclock: 20,
      billable: disposition === 'billable' ? 20 : 0,
      free: disposition === 'courtesy' ? 20 : 0,
    });
    expect(reviewed.logs).toMatchObject([{ disposition, minutes: 20 }]);
    expect(reviewed.timeMatches).toMatchObject([{ sameWork: true, minutes: 20 }]);
    const prepared = await f.pm.post(path + '/billing/prepare').send({});
    if (disposition === 'billable') {
      expect(prepared.status).toBe(200);
      expect(prepared.body).toMatchObject({ billingMinutes: 20, billingStatus: 'pending_approval' });
    } else {
      expect(prepared.status).toBe(400);
      expect(prepared.body.error).toMatch(/no billable time|not billed/i);
    }
  },
);

it('holds work shared by two tickets until one manager assigns it, then allows one preparation only', async () => {
  const f = await fixture();
  const a = await f.ticket(),
    b = await f.ticket();
  const path = (t: { id: string }) => '/api/service/tickets/' + t.id;
  const [project, other] = await db
    .insert(tcProjects)
    .values([{ name: 'Same job', coreProjectId: f.jobId }, { name: 'Unrelated job' }])
    .returning();
  await f.field.patch(path(a)).send({ timeclockProjectId: project!.id }).expect(403);
  await f.pm.patch(path(a)).send({ timeclockProjectId: other!.id }).expect(400);
  await f.pm.patch(path(a)).send({ timeclockProjectId: project!.id }).expect(200);
  const [worker] = await db
    .insert(workers)
    .values({
      username: 'allocation',
      firstName: 'Test',
      lastName: 'Worker',
      role: 'technician',
      coreUserId: f.tech.id,
    })
    .returning();
  const start = new Date(Date.now() - 3600_000);
  const [entry] = await db
    .insert(timeEntries)
    .values({
      userId: worker!.id,
      projectId: project!.id,
      clockInTime: start,
      clockOutTime: new Date(start.getTime() + 1200_000),
      locationType: 'service-call',
    })
    .returning();
  const assignment = { entryId: entry!.id, minutes: 20, date: localDate(start), action: 'assign' };
  for (const t of [a, b]) {
    const ticket = (await f.pm.patch(path(t)).send({ coverage: 'billable' }).expect(200)).body;
    expect(ticket.timeclock.entries[0]).toMatchObject({ allocation: 'held', minutes: 20 });
    expect(ticket.minutes.billable).toBe(0);
    expect((await f.pm.post(path(t) + '/billing/prepare').send({})).body.code).toBe('time_review');
  }
  await f.field
    .post(path(a) + '/assign-time')
    .send(assignment)
    .expect(403);
  const attempts = await Promise.all([a, b].map((t) => f.pm.post(path(t) + '/assign-time').send(assignment)));
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
  const [winner, loser] = attempts[0]!.status === 200 ? [a, b] : [b, a];
  expect((await f.pm.get(path(winner))).body.minutes.billable).toBe(20);
  expect((await f.pm.get(path(loser))).body.timeclock.entries).toHaveLength(0);
  const results = await Promise.all([1, 2].map(() => f.pm.post(path(winner) + '/billing/prepare').send({})));
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  await f.pm
    .post(path(winner) + '/assign-time')
    .send({ ...assignment, action: 'release' })
    .expect(409);
  await f.pm
    .post(path(loser) + '/billing/prepare')
    .send({})
    .expect(400);
  expect(
    (await db.execute(sql`select billing_minutes from core.service_tickets where billing_status='pending_approval'`))
      .rows,
  ).toEqual([{ billing_minutes: 20 }]);
});

it('limits service API prices and invoice data to authorized finance scopes and hides private payment links', async () => {
  const f = await fixture();
  const ticket = await f.ticket();
  const path = '/api/service/tickets/' + ticket.id;
  await db.execute(sql`update core.service_tickets set billing_rate_cents=12100,billing_amount_cents=24200,
    invoice_number='INV-TEST',invoice_url='https://example.com/private-billing' where id=${ticket.id}`);
  const service = await f.token(f.owner.id, ['service:read']);
  const finance = await f.token(f.owner.id, ['service:read', 'balances:read']);
  const get = (token: string, route: string) =>
    request(app)
      .get(route)
      .set('Authorization', 'Bearer ' + token);
  const view = (await get(service, path).expect(200)).body;
  expect(view.permissions).toMatchObject({ finances: false, prices: false });
  expect(JSON.stringify(view)).not.toMatch(/INV-TEST|private-billing|billingRateCents|billingAmountCents/);
  await get(service, '/api/service/settings').expect(403);
  expect((await get(service, '/api/service/plans').expect(200)).body.tiers[0]).not.toHaveProperty('monthlyCents');
  const withBalances = (await get(finance, path).expect(200)).body;
  expect(withBalances).toMatchObject({ billingRateCents: 12100, billingAmountCents: 24200, invoiceNumber: 'INV-TEST' });
  expect(withBalances).not.toHaveProperty('invoiceUrl');
  expect((await f.admin.get(path)).body.invoiceUrl).toBe('https://example.com/private-billing');
});

it('keeps guide and personal call discovery scoped, reads the installed register and audits a bot delivery', async () => {
  const f = await fixture();
  const manage = await f.token(f.manager.id, ['service:read', 'projects:read', 'crm:read']);
  const tech = await f.token(f.tech.id, ['service:write']);
  const owner = await f.token(f.owner.id, ['core:read', 'service:read', 'crm:read']);
  expect(await rpc(manage, 'tools/list')).toContain('service_guide_preview');
  expect(await rpc(tech, 'tools/list')).not.toContain('service_guide_preview');
  expect(await rpc(manage, 'tools/list')).not.toContain('service_personal_calls');
  expect(await rpc(owner, 'tools/list')).toContain('service_personal_calls');
  expect((await call(manage, 'service_guide_preview', { jobId: f.jobId })).guide.equipment).toHaveLength(3);
  expect((await call(owner, 'core_today', { cards: ['service-check-ins'] })).cards[0].count).toBe(1);
  expect((await call(owner, 'service_personal_calls')).calls).toHaveLength(1);
  const ticket = await f.ticket();
  await f.field
    .patch('/api/service/tickets/' + ticket.id)
    .send({ assignedUserId: f.tech.id })
    .expect(200);
  const found = await call(tech, 'service_site_equipment', { siteId: f.siteId });
  expect(found.equipment.map((e: { sourceUnit: number }) => e.sourceUnit)).toEqual([1, 2, 3]);
  const input = { ticketId: ticket.id, equipmentId: found.equipment[0].id };
  const start = await call(tech, 'service_return_record', { ...input, action: 'start' });
  const received = await call(tech, 'service_return_record', {
    ...input,
    action: 'delivered',
    on: localDate(),
    expectedUpdatedAt: start.updatedAt,
  });
  expect(received.deliveredOn).toBe(localDate());
  expect(await call(tech, 'service_return_record', { ...input, action: 'installed' })).toBeNull();
  expect((await db.select().from(auditLog).where(eq(auditLog.action, 'return.delivered')))[0]?.actorKind).toBe('bot');
});

it('keeps an ambiguous property on hold and never creates a second register on retry', async () => {
  const f = await fixture();
  const [job] = await db.insert(projects).values({ name: 'Second project', customerId: f.client.id }).returning();
  await db.insert(properties).values({ customerId: f.client.id, address1: 'Second address' });
  const held = await prepareServiceHandover(db, job!.id, f.owner.id);
  expect(held.siteId).toBeNull();
  expect(held.hold).toMatch(/property/);
  const before = await f.units();
  const results = await Promise.all([1, 2].map(() => prepareServiceHandover(db, f.jobId, f.owner.id)));
  expect(results.every((r) => r.siteId === f.siteId)).toBe(true);
  expect(await f.units()).toHaveLength(before.length);
  const added = (
    await f.field
      .post(f.site + '/equipment')
      .send({ name: 'Additional speakers', quantity: 3 })
      .expect(201)
  ).body;
  expect(added.quantity).toBe(1);
  expect((await f.units()).filter((d) => d.name === 'Additional speakers')).toHaveLength(3);
  expect((await f.details()).guide.equipment).toHaveLength(3);
  await f.field
    .post(f.site + '/equipment')
    .send({ name: 'Wrong assignment', jobId: job!.id, installedOn: localDate() })
    .expect(400);
});

it('rejects internal labels, private addresses and untrusted equipment links', () => {
  for (const raw of ['Internal notes', 'Cost 150', 'Password fish', '192.168.1.1', '<img src=x>', '$500'])
    expect(guideLabel(raw)).toBeNull();
  for (const raw of [
    'javascript:foo',
    'https://localhost/',
    'https://127.0.0.1/',
    'https://example.com/?private=x',
    'https://example.com/portal/ABC',
    'https://user:pass@example.com/',
  ])
    expect(publicGuideLink(raw)).toBeNull();
});
