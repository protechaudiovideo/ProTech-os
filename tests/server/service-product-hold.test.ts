import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { customers, projects, properties, siteEquipment } from '@shared/schema';
import * as P from '@shared/schema/projects';
import { productCheckHold } from '@shared/product-checks';
import { addDays, localDate } from '../../server/lifecycle/store';
import { portalFor } from '../../server/proposals/portal/tokens';
import { prepareServiceHandover } from '../../server/service/owner-guide';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

async function fixture() {
  const manager = await createUser({ email: 'service@example.test', role: 'admin' });
  const staff = await loggedIn(manager.email);
  await db.insert(P.featureSettings).values({ id: 'inventory_app', enabled: true });
  const [customer] = await db.insert(customers).values({ displayName: 'Birch House' }).returning();
  const [property] = await db.insert(properties).values({ customerId: customer!.id, address1: 'Birch Lane' }).returning();
  const [job] = await db.insert(projects).values({
    customerId: customer!.id, propertyId: property!.id, name: 'Media room', dtoolsStage: 'Accepted',
  }).returning();
  const jobId = job!.id;
  const [list] = await db.insert(P.projects).values({ name: 'Media room', coreProjectId: jobId }).returning();
  const projectId = list!.id;
  const [line] = await db.insert(P.items).values([
    { projectId, itemName: 'Ceiling speaker', modelPartSku: 'S-8', installed: 'Yes', qtyRequired: 2, serialMacIp: 'A100;A101' },
    { projectId, itemName: 'Rack amplifier', modelPartSku: 'AMP-5', qtyRequired: 1, qtyInstalled: 1 },
  ]).returning();
  const itemId = line!.id;
  const today = localDate();
  await db.execute(sql`insert into core.job_handovers(job_id,trained_on,training_summary,programmed_on,programming_summary,
    handover_on,demonstration,accepted_by,support_owner,support_on)
    values(${jobId},${today},'Training',${today},'Programming',${today},'Demonstration','Client','Service',${today})`);
  await db.execute(sql`insert into core.job_handover_events(job_id,revision,operation_id,fingerprint,actor_id,actor_name,via,event,detail)
    select j.id,ev.n,gen_random_uuid(),'test',${manager.id},'Test','session',ev.kind,
      jsonb_build_object('site',jsonb_build_object('customerId',j.customer_id,'propertyId',j.property_id))
    from core.projects j cross join (values (1,'programming'),(2,'training'),(3,'handover'),(4,'support')) ev(n,kind)
    where j.id=${jobId}`);
  const sync = async () => {
    const result = await prepareServiceHandover(db, jobId, manager.id);
    expect(result.hold).toBeNull();
    return result.siteId!;
  };
  const staging = '/api/inventory/staging';
  const version = async () => {
    const board = (await staff.get(staging).query({ projectId }).expect(200)).body;
    return board.items.find((i: { itemId: string }) => i.itemId === itemId).checkVersion;
  };
  const flag = async () => {
    const checkId = randomUUID();
    await staff.post(staging + '/check').send({
      action: 'flag', itemId, projectId, eventId: checkId, version: await version(), kind: 'finish',
      expected: 'White', observed: 'Black', proof: 'Private packing list', dueOn: today,
    }).expect(200);
    return async (originalLabelCorrection?: string) => {
      await staff.post(staging + '/check').send({
        action: 'verify', itemId, projectId, checkId, eventId: randomUUID(), version: await version(),
        confirmed: 'White', proof: 'Verified label on the actual speaker',
      }).expect(originalLabelCorrection ? 409 : 200);
      if (originalLabelCorrection) {
        await staff.post(staging + '/check').send({
          action: 'dismiss', itemId, projectId, checkId, eventId: randomUUID(), version: await version(),
          proof: originalLabelCorrection,
        }).expect(200);
      }
    };
  };
  const guide = '/api/service/guides/' + jobId;
  const printable = '/api/money/jobs/' + jobId + '/closeout/guide';
  const status = async () => (await staff.get(guide).expect(200)).body;
  const review = async (action: object, expected = 200) => {
    const { version, revision } = await status();
    await staff.post(guide + '/review').send({ version, revision, ...action }).expect(expected);
  };
  const equipment = async (siteId: string) => (await staff.get('/api/service/sites/' + siteId).expect(200)).body.equipment;
  const prepareReview = async () => {
    const { token } = await portalFor(db, jobId, customer!.id, manager.id);
    await staff.post('/api/service/support-contact').send({
      action: 'verify', expectedId: null, phone: '215-555-0133', requestUrl: null, sourceRef: 'Fixture contact',
      verifiedOn: today, validThrough: addDays(today, 30), confirmed24Hours: true,
    }).expect(200);
    await review({ action: 'demonstrated', on: today, topics: ['general'] });
    return '/api/public/portal/' + token + '/guide';
  };
  return {
    staff, manager, customerId: customer!.id, projectId, itemId, jobId, today, sync, flag, status, review, equipment,
    printable, prepareReview, guide,
  };
}

it('does not convert a disputed legacy check mark into new registered units or issue a partial guide', async () => {
  const f = await fixture();
  const verify = await f.flag();
  await f.staff.get(f.printable + '.pdf').expect(409);
  const site = await f.sync();
  expect(await f.equipment(site)).toMatchObject([{ name: 'Rack amplifier' }]);
  const portal = await f.prepareReview();
  const preview = await f.status();
  expect(preview.remaining).toEqual([productCheckHold]);
  await f.review({ action: 'show', reviewed: true }, 409);
  await request(app).get(portal).expect(404);
  expect(preview.guide.equipment).toMatchObject([{ name: 'Rack amplifier' }]);
  await f.staff.get(f.printable).expect(409);
  await f.staff.get(f.printable + '.pdf').expect(409);
  await f.review({ action: 'received', on: f.today }, 409);
  const closeout = (await db.execute(sql`select guide_made from core.job_closeout where job_id=${f.jobId}`)).rows[0];
  expect(closeout!.guide_made).toBeNull();
  await verify();
  expect(await f.equipment(site)).toHaveLength(1);
  await f.sync();
  await f.sync();
  expect(await f.equipment(site)).toHaveLength(3);
  expect((await f.status()).remaining).not.toContain(productCheckHold);
});

it('withdraws the prior portal view during a dispute without losing receipts, service successors or support', async () => {
  const f = await fixture();
  const siteId = await f.sync();
  const [old] = await db.select().from(siteEquipment).where(eq(siteEquipment.sourceItemId, f.itemId));
  await db.update(siteEquipment).set({ removedAt: new Date() }).where(eq(siteEquipment.id, old!.id));
  const [replacement] = await db.insert(siteEquipment).values({
    jobId: f.jobId, siteId, name: 'Replacement speaker', replacesId: old!.id, serial: 'NEXT-001',
    installedOn: f.today, fieldReviewed: true,
  }).returning();
  const path = await f.prepareReview();
  await f.review({ action: 'received', on: f.today });
  await f.review({ action: 'show', reviewed: true });
  expect((await request(app).get(path).expect(200)).text).toContain('Replacement speaker');
  const records = async () => (await db.select().from(siteEquipment).where(eq(siteEquipment.siteId, siteId)).orderBy(siteEquipment.id));
  const before = await records();
  const { version, revision } = await f.status();
  const verify = await f.flag();
  await request(app).get(path).expect(404);
  await request(app).get(path + '.pdf').expect(404);
  await f.review({ action: 'show', reviewed: true }, 409);
  await f.review({ action: 'received', on: f.today }, 409);
  await f.sync();
  expect(await records()).toEqual(before);
  const units = [
    { name: 'Ceiling speaker', productCheckOpen: true },
    { name: 'Rack amplifier', productCheckOpen: false },
    { name: 'Replacement speaker', replacesId: old!.id, productCheckOpen: true },
  ];
  expect(await f.equipment(siteId)).toMatchObject(units);
  const caller = await f.staff.post('/api/admin/tokens').send({
    name: 'Service review', userId: f.manager.id, scopes: ['service:read', 'crm:read', 'projects:read'],
  }).expect(201);
  const read = async (name: string, args: object) =>
    (await request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + caller.body.token)
      .send(args).expect(200)).body.result;
  const register = await read('service_site_equipment', { siteId });
  expect(register.equipment).toMatchObject(units);
  expect(JSON.stringify(register)).not.toContain('Private packing list');
  const status = await read('service_guide_preview', { jobId: f.jobId });
  expect(status.guide.equipment).toMatchObject([{ name: 'Rack amplifier' }]);
  expect(JSON.stringify(status)).not.toContain('Private packing list');
  expect(status.remaining).toContain(productCheckHold);
  await f.staff.post('/api/service/tickets').send({
    siteId, customerId: f.customerId, jobId: f.jobId, title: 'Check playback',
  }).expect(201);
  await f.staff.patch('/api/service/sites/' + siteId + '/equipment/' + replacement!.id)
    .send({ model: 'S-8W' }).expect(200);
  await verify();
  const corrected = await f.status();
  expect(corrected.remaining).toEqual([]);
  expect(corrected.guide.equipment).toHaveLength(3);
  expect(corrected.version).not.toBe(version);
  expect(corrected.portal).toBe('stale');
  expect(corrected.receivedOn).toBeNull();
  const receipt = (await db.execute(sql`select received_on::text,received_version from core.service_guide_reviews
    where job_id=${f.jobId}`)).rows[0];
  expect(receipt).toEqual({ received_on: f.today, received_version: version });
  await f.staff.post(f.guide + '/review').send({ action: 'show', reviewed: true, version, revision }).expect(409);
  await request(app).get(path).expect(404);
  await f.review({ action: 'show', reviewed: true });
  expect((await request(app).get(path).expect(200)).text).toContain('S-8W');
});

it('retains installed custody evidence and leaves an identical unit at another property alone', async () => {
  const f = await fixture();
  const [other] = await db.insert(properties).values({ customerId: f.customerId, address1: 'Elm Lane' }).returning();
  const [job] = await db.insert(projects).values({
    customerId: f.customerId, propertyId: other!.id, name: 'Other house',
  }).returning();
  const [list] = await db.insert(P.projects).values({ name: 'Other house', coreProjectId: job!.id }).returning();
  await db.insert(P.items).values({
    projectId: list!.id, itemName: 'Ceiling speaker', modelPartSku: 'S-8', qtyInstalled: 1, qtyRequired: 1,
  });
  const [room] = (await db.execute(sql`insert into purchasing.room_requirements(project_id,item_id,room,phase,quantity,basis)
    values(${f.projectId},${f.itemId},'Den','install',1,'fixture') returning id`)).rows;
  const [lot] = (await db.execute(sql`insert into purchasing.custody(requirement_id,state,serial,quantity)
    values(${room!.id},'installed','PHYSICAL-1',1) returning id`)).rows;
  await db.execute(sql`insert into purchasing.custody_events
    (id,item_id,requirement_id,custody_id,action,actor_id,actor_name,source,input_hash,snapshot)
    values(gen_random_uuid(),${f.itemId},${room!.id},${lot!.id},'install',${f.manager.id},'Test','fixture','test','{}')`);
  const site = await f.sync();
  const [installed] = await db.select().from(siteEquipment).where(eq(siteEquipment.sourceItemId, f.itemId));
  const verify = await f.flag();
  await f.sync();
  expect(await f.equipment(site)).toEqual(expect.arrayContaining([expect.objectContaining({
    id: installed!.id, custodyId: lot!.id, serial: 'PHYSICAL-1', productCheckOpen: true,
  })]));
  expect((await f.status()).guide.equipment).toMatchObject([{ name: 'Rack amplifier' }]);
  const otherSite = await prepareServiceHandover(db, job!.id, f.manager.id);
  expect(otherSite.hold).toBeNull();
  expect(await f.equipment(otherSite.siteId!)).toMatchObject([{ name: 'Ceiling speaker', productCheckOpen: false }]);
  const otherGuide = (await f.staff.get('/api/service/guides/' + job!.id).expect(200)).body;
  expect(otherGuide.remaining).not.toContain(productCheckHold);
  expect(otherGuide.guide.equipment).toMatchObject([{ name: 'Ceiling speaker' }]);
  await verify('Owner confirmed the original PHYSICAL-1 label was white. The packing list was misread.');
  expect((await f.status()).guide.equipment).toHaveLength(2);
  expect((await db.select().from(siteEquipment).where(eq(siteEquipment.id, installed!.id)))[0]).toEqual(installed);
});

it('keeps the guide private when a correction removes the disputed installation count', async () => {
  const f = await fixture();
  const clear = await f.flag();
  const path = '/api/money/jobs/' + f.jobId + '/closeout/lines/' + f.itemId + '/installed';
  await f.staff.post(path).send({ installed: false }).expect(200);
  await f.sync();
  const portal = await f.prepareReview();
  const held = await f.status();
  expect(held.guide.equipment).toMatchObject([{ name: 'Rack amplifier' }]);
  expect(held.remaining).toContain(productCheckHold);
  expect(held.productCheckOpen).toBe(true);
  expect(held.guide).not.toHaveProperty('productCheckOpen');
  await f.staff.get(f.printable + '.pdf').expect(409);
  await f.review({ action: 'received', on: f.today }, 409);
  await f.review({ action: 'show', reviewed: true }, 409);
  await request(app).get(portal).expect(404);
  await clear();
  const verified = await f.status();
  expect(verified.productCheckOpen).toBeFalsy();
  expect(verified.guide.equipment).toHaveLength(1);
  await request(app).get(portal).expect(404);
});
