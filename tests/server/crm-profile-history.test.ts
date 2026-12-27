import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, customers, properties } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';
import { sha256 } from '../../server/lib/crypto';
import { agent, app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, listTools } from './projects/bot-tools';

const archive = '/api/crm/client-archive';
const first = {
  kind: 'profile', name: 'Test household', url: 'https://app.notion.com/p/' + 'a'.repeat(32),
  preferred: 'Email', communication: 'Private preference', updated: '2026-12-14',
  sections: [{ title: 'Private detail', items: ['Unit one only'] }],
};
const second = { ...first, url: 'https://app.notion.com/p/' + 'b'.repeat(32),
  sections: [{ title: 'Private detail', items: ['Unit two only'] }] };
const sourceKey = sha256(JSON.stringify(['notion', first.url]));
const retrieve = (id: string) => '/api/crm/customers/' + id + '/profile/history';
const exact = (id: string, revision: number) => retrieve(id) + '/' + sourceKey + '/' + revision;
let admin: Awaited<ReturnType<typeof loggedIn>>, actor: string, customerId: string, unrelated: string;
const upload = (records: unknown[], apply = true) => admin.post(archive).send({apply, archive: {version: 1, records}});
const history = () => admin.get(retrieve(customerId)).query({sourceKey});
const call = (token: string, name: string, args: object) =>
  request(app).post('/api/agent/tools/crm_profile_' + name).set('Authorization', 'Bearer ' + token).send(args);

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  actor = (await createUser({ email: 'archive@example.com', role: 'admin' })).id;
  admin = await loggedIn('archive@example.com');
  const [household, other] = await db.insert(customers).values([
    { displayName: first.name, notes: first.url + '\n' + second.url },
    { displayName: first.name },
  ]).returning();
  customerId = household!.id;
  unrelated = other!.id;
});
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

it('preserves exact versions by page for one household with two properties and no live source', async () => {
  const sites = await db.insert(properties).values([
    { customerId, address1: '1 Fixture Street' }, { customerId, address1: '2 Fixture Street' },
  ]).returning();
  await upload([first, second]).expect(200);
  const edit = { ...first, communication: 'Private correction' };
  await upload([edit], false).expect(409);
  await upload([edit]).expect(409);
  const version2 = { ...edit, expectedRevision: 1 };
  await upload([version2], false).expect(200);
  expect((await history()).body.items).toHaveLength(1);
  await upload([version2]).expect(200);
  await upload([version2]).expect(200);
  const list = await history().expect(200);
  expect(list.body.items).toMatchObject([
    { revision: 2, currentForSource: true, sourceUrl: first.url, sha256: sha256(JSON.stringify(edit)), verified: true },
    { revision: 1, currentForSource: false, sourceUrl: first.url, sha256: sha256(JSON.stringify(first)), verified: true },
  ]);
  expect(list.body.items[1].sourceKey).toBe(sourceKey);
  const old = await admin.get(exact(customerId, 1)).expect(200);
  expect(old.body).toMatchObject({ recordedBy: actor, profile: first });
  expect(old.headers['cache-control']).toContain('no-store');
  expect((await admin.get(exact(customerId, 2))).body.profile).toEqual(edit);
  const page = await admin.get(retrieve(customerId)).query({limit: 1});
  expect(page.body).toMatchObject({nextOffset:1});
  const items = (await admin.get(retrieve(customerId))).body.items;
  expect(items).toHaveLength(3);
  const otherSource = items.find((item: { sourceUrl: string }) => item.sourceUrl === second.url);
  expect((await admin.get(retrieve(customerId) + '/' + otherSource.sourceKey + '/1')).body.profile).toEqual(second);
  expect(await db.select().from(properties)).toEqual(sites);
  const copies = (await db.execute(sql`select * from core.client_profile_history`)).rows;
  expect(copies).toHaveLength(1);
  expect(JSON.stringify([copies, await db.select().from(auditLog)])).not.toMatch(/private preference|private correction|unit one|notion\.com/i);
});

it('orders same-day source timestamps and stops older, conflicting and concurrent replacements', async () => {
  const morning = { ...first, sourceEditedAt:'2026-12-14T09:00:00-05:00' };
  const afternoon = { ...first, sourceEditedAt:'2026-12-14T19:00:00.000Z', preferred:'Phone' };
  await upload([morning]).expect(200);
  await upload([afternoon]).expect(200);
  await upload([morning]).expect(409);
  await upload([{ ...afternoon, preferred: 'Mail', expectedRevision:2 }]).expect(409);
  await upload([second, { ...first, updated:'2026-12-13' }]).expect(400);
  expect((await admin.get(retrieve(customerId))).body.items).toHaveLength(2);
  const responses = await Promise.all(['A', 'B'].map(value => upload([{ ...first, expectedRevision: 2, preferred: value }])));
  expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
  expect((await history()).body.items.map((item: {revision: number})=>item.revision)).toEqual([3,2,1]);
  await upload([first]).expect(409);
  await upload([{ ...first, expectedRevision:1 }]).expect(409);
  await admin.get(exact(customerId, 4)).expect(404);
});

it('keeps legacy evidence, can open the last good version when a newer copy is unreadable, and honors removal', async () => {
  await db.execute(sql`insert into core.client_archive(source_key,group_key,customer_id,kind,as_of,sealed_data)
    values (${sourceKey},${sourceKey},${customerId},'profile',${first.updated},${seal(first)})`);
  await upload([first]).expect(200);
  const changed = { ...first, updated:'2026-12-15' };
  await upload([changed]).expect(200);
  const old = await admin.get(exact(customerId, 1)).expect(200);
  expect(old.body).toMatchObject({ profile:first, recordedBy:null, evidence:{ recordedAt:null } });
  await db.execute(sql`update core.client_archive set sealed_data=${seal(second)} where source_key=${sourceKey}`);
  expect((await history()).body.items).toMatchObject([{verified:false, sourceUrl:null}, {verified:true}]);
  await admin.get(exact(customerId, 2)).expect(400);
  await admin.get(exact(customerId, 1)).expect(200);
  await upload([{ ...first, updated:'2026-12-16' }]).expect(400);
  await db.update(customers).set({removedAt:new Date()}).where(eq(customers.id,customerId));
  expect((await history()).body.items).toEqual([]);
  await admin.get(exact(customerId, 1)).expect(404);
  await db.execute(sql`delete from core.client_archive where source_key=${sourceKey}`);
  expect((await db.execute(sql`select * from core.client_profile_history`)).rows).toEqual([]);
});

it('does not extend a profile after the match moves or the client is removed', async () => {
  await upload([first]).expect(200);
  const changed = { ...first, updated:'2026-12-15' };
  await db.update(customers).set({notes:''}).where(eq(customers.id,customerId));
  await db.update(customers).set({notes:first.url}).where(eq(customers.id,unrelated));
  await upload([changed],false).expect(409);
  await upload([changed]).expect(409);
  await db.update(customers).set({notes:''}).where(eq(customers.id,unrelated));
  await db.update(customers).set({removedAt:new Date()}).where(eq(customers.id,customerId));
  await upload([changed],false).expect(409);
  await upload([changed]).expect(409);
  expect((await db.execute(sql`select * from core.client_profile_history`)).rows).toEqual([]);
  await db.update(customers).set({removedAt:null}).where(eq(customers.id,customerId));
  expect((await admin.get(exact(customerId,1))).body.profile).toEqual(first);
});

it('restricts evidence to CRM admins and the private copy to their signed-in session', async () => {
  await upload([first]).expect(200);
  await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const field = await loggedIn('pm@example.com');
  await agent().get(retrieve(customerId)).expect(401);
  await field.get(retrieve(customerId)).expect(403);
  await field.get(exact(customerId, 1)).expect(403);
  await admin.get(exact(unrelated, 1)).expect(404);
  const allowed = await botTokens('Archive admin','admin');
  const reader = await allowed.mint(['crm:read']);
  const query = {customerId, sourceKey, revision:1};
  for (const denied of [await allowed.mint(['core:read']), await (await botTokens()).mint(['crm:write'])]) {
    expect((await listTools(denied)).filter(t=>t.name.startsWith('crm_profile_'))).toEqual([]);
    await call(denied,'history',{customerId}).expect(403);
    await call(denied,'revision',query).expect(403);
  }
  expect((await listTools(reader)).map(t=>t.name)).toEqual(expect.arrayContaining(['crm_profile_history','crm_profile_revision']));
  await call(reader,'revision',{ ...query, includePrivate:true }).expect(400);
  await call(reader,'revision',{ ...query, customerId:unrelated }).expect(404);
  const list = (await call(reader,'history',{customerId}).expect(200)).body.result;
  const detail = (await call(reader,'revision',query).expect(200)).body.result;
  expect(detail).toEqual({...list.items[0], adminPath: exact(customerId, 1)});
  expect(JSON.stringify([list,detail])).not.toMatch(/household|private|unit one|sealed_data|recordedBy|invoice/i);
  await request(app).get(detail.adminPath).set('Authorization', 'Bearer ' + reader).expect(403);
  await request(app).post(archive).set('Authorization', 'Bearer ' + reader).send({}).expect(403);
  await db.update(customers).set({ mergedIntoId:unrelated }).where(eq(customers.id,customerId));
  await call(reader,'revision',query).expect(404);
  expect((await call(reader,'history',{customerId})).body.result.items).toEqual([]);
});
