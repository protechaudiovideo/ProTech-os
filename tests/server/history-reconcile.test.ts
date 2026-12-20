import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { customers, files, invoiceMilestones, projects, purchaseRequests } from '@shared/schema';
import request from 'supertest';
import { seal } from '../../server/lib/seal';
import { app, db, resetDb, createUser, loggedIn } from './helpers';
import { resetEnvCache } from '../../server/env';
import { setDToolsGet, type DToolsGet } from '../../server/integrations/dtools';
import { setStorage } from '../../server/platform/files';
import { beginSnapshot, decode, nextBatch, type Row } from '../../server/proposals/os/history-snapshot';
import { matchHistory, publishHistory } from '../../server/proposals/os/history-match';

const project = { id: 'o1', clientId: 'c1', name: 'Theater', number: 'P-1' };
const contract = { id: 's1', projectId: project.id };
const file = { id: randomUUID(), name: 'Agreement.pdf', url: 'https://dtcloudprodstorage.blob.core.windows.net/tenants/a/Agreement.pdf?sig=fixture' };
const products = [{ projectId: 'o1' }, { projectId: 'unrelated' }];
const source: DToolsGet = async (path, { id }) => {
  switch (path) {
    case '/Projects/GetProjects': return { projects: [project], totalProjects: 1 };
    case '/Opportunities/GetOpportunities': return { opportunities: [project], totalOpportunities: 1 };
    case '/ServiceContracts/GetServiceContracts': return { serviceContracts: [contract], totalServiceContracts: 1 };
    case '/ServiceContracts/GetServiceContract': return contract;
    case '/Clients/GetClient': return { id: 'c1', name: 'Test' };
    case '/Opportunities/GetOpportunity': return { ...project, quoteIds: ['q1'], files: [file] };
    // One overlapping ID and one revision discoverable only in the list.
    case '/Quotes/GetQuotes': return [{ id: 'q1' }, { id: 'q2' }];
    case '/Quotes/GetQuote': return {
      id, name: 'Theater', number: id === 'q1' ? 'Q-1' : 'Q-2', version: id === 'q1' ? 1 : 2,
      opportunityId: project.id, state: 'Accepted', price: 150,
      items: [{ id: 1, name: 'Bracket', type: 'Product', quantity: 1, unitPrice: 150, planViews: [file] }],
    };
    case '/Projects/GetProject': return { ...project, changeOrderIds: ['co1'], payments: [{ amount: 20 }] };
    case '/ChangeOrders/GetChangeOrders': return [{ id: 'co1' }];
    case '/ChangeOrders/GetChangeOrder': return { id: 'co1', projectId: project.id };
    case '/TimeEntries/GetTimeEntries': return { timeEntries: products };
    case '/PurchaseOrders/GetPurchaseOrders': return { purchaseOrders: [{ id: 'po1' }] };
    case '/PurchaseOrders/GetPurchaseOrder': return { id: 'po1', products };
    case '/Files/GetFile': return file;
    default: throw new Error('Unexpected D-Tools read ' + path);
  }
};

let actor: string;
const get = vi.fn(source);
const blobs = new Map<string, Buffer>();
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('%PDF-1.4\nFixture\n%%EOF\n', { headers: { 'content-type': 'application/pdf' } })));
  blobs.clear();
  setStorage({
    kind: 'local',
    async get(key) { return blobs.get(key) ?? null; },
    async put(key, bytes) { blobs.set(key, bytes); },
    async delete(key) { blobs.delete(key); },
  });
  setDToolsGet(get.mockClear());

  actor = (await createUser({ email: 'admin@example.invalid', role: 'admin' })).id;
  const [client] = await db.insert(customers).values({ displayName: 'Test', dtoolsId: 'c1' }).returning();
  await db.insert(projects).values({ name: 'Theater', number: 'P-1', dtoolsId: 'o1', customerId: client!.id });
  await db.execute(sql`insert into proposals.tenants(id,name,company,revision,created_at,updated_at)
    values ('protech','Test','{}',9,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.clients(id,tenant_id,name,customer_id,rev,created_at,updated_at)
    values ('cl1','protech','Test',${client!.id},1,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,source,dtools_id,rev,created_at,updated_at)
    values ('op1','protech','cl1','Local name','won','dtools','o1',2,'2026-01-01','2026-01-01')`);
  await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,total_cents,source,dtools_id,rev,created_at,updated_at)
    values ('qt1','protech','op1','DT-Q-1',1,'accepted','','{"title":"Preserved","lines":[]}',500,'dtools','q1',3,'2026-01-01','2026-01-01')`);
});

afterEach(() => {
  setStorage(undefined);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('D-Tools history reconciliation', () => {
  it('resumes once per source record, preserves linked work and publishes only the missing revision', async () => {
    await beginSnapshot(db, actor);
    await nextBatch(db, 0);
    await expect(publishHistory(db, actor, '9')).rejects.toThrow(/incomplete/i);
    await nextBatch(db);
    await nextBatch(db);
    // Children are complete, but the shared attachment is still waiting.
    await expect(publishHistory(db, actor, '9')).rejects.toThrow(/incomplete/i);
    await nextBatch(db);
    await expect(publishHistory(db, actor, '8')).rejects.toThrow(/Workspace changed/);
    const { summary } = await matchHistory(db);
    expect(summary).toMatchObject({
      newClients: 0, newOpportunities: 0, newQuotes: ['DT-Q-2'], linkedQuotes: 2,
      reviews: [], empty: [], differences: expect.arrayContaining(['DT-Q-1']),
    });
    expect((await db.execute(sql`select id from proposals.quotes`)).rows).toEqual([{ id: 'qt1' }]);
    expect(await publishHistory(db, actor, '9')).toEqual(summary);
    await expect(publishHistory(db, actor, '10')).rejects.toThrow(/complete/);
    await expect(nextBatch(db)).rejects.toThrow(/complete/);

    const rows = (await db.execute<Row>(sql`select * from proposals.dt_history where published order by kind,source_id`)).rows;
    expect(rows.map(r => [r.kind, r.source_id, r.parent_id])).toEqual([
      ['change', 'co1', 'o1'], ['client', 'c1', null], ['opportunity', 'o1', 'c1'], ['project', 'o1', 'c1'],
      ['quote', 'q1', 'o1'], ['quote', 'q2', 'o1'], ['service', 's1', 'o1'],
    ]);
    expect(rows.find(r => r.source_id === 'q1')?.local_id).toBe('qt1');
    expect(JSON.stringify(rows)).not.toContain('sig=fixture');
    expect(decode(rows.find(r => r.kind === 'project')!)).toMatchObject({
      payments: [{ amount: 20 }], timeEntries: [{ projectId: 'o1' }],
      purchaseOrders: [{ id: 'po1', products: [{ projectId: 'o1' }] }],
    });
    expect(get.mock.calls.filter(([path]) => path === '/Clients/GetClient')).toHaveLength(1);
    expect(get.mock.calls.filter(([path]) => path === '/Quotes/GetQuote')).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(blobs.size).toBe(1);
    const stored = await db.select().from(files);
    expect(stored).toHaveLength(1);
    expect((await db.execute(sql`select file_id, attempted from proposals.dt_history_files`)).rows)
      .toEqual([{ file_id: stored[0]!.id, attempted: true }]);
    expect((await db.execute(sql`select source_id from proposals.dt_history_links order by source_id`)).rows)
      .toEqual([{ source_id: 'o1' }, { source_id: 'q1' }, { source_id: 'q2' }]);

    expect((await db.execute(sql`select id from proposals.clients`)).rows).toEqual([{ id: 'cl1' }]);
    expect((await db.execute(sql`select id,name from proposals.opportunities`)).rows).toEqual([{ id: 'op1', name: 'Local name' }]);
    expect((await db.execute(sql`select id,opportunity_id,dtools_id,number,version::int,status,content::jsonb->>'title' as title,
      total_cents::int from proposals.quotes order by version`)).rows).toEqual([
      { id: 'qt1', opportunity_id: 'op1', dtools_id: 'q1', number: 'DT-Q-1', version: 1, status: 'accepted', title: 'Preserved', total_cents: 500 },
      expect.objectContaining({ opportunity_id: 'op1', dtools_id: 'q2', number: 'DT-Q-2', version: 2 }),
    ]);
    expect(await db.select().from(customers)).toHaveLength(1);
    expect(await db.select().from(projects)).toHaveLength(1);
    expect(await db.select().from(invoiceMilestones)).toHaveLength(0);
    expect(await db.select().from(purchaseRequests)).toHaveLength(0);
  });

  it('only serves published originals to authorized staff and protects the one-time review', async () => {
    const admin = await loggedIn('admin@example.invalid');
    await createUser({email:'manager@example.invalid',role:'project_manager'});
    const manager = await loggedIn('manager@example.invalid');
    const path = '/api/proposals/os/history';
    await manager.get(path+'/review').expect(403);
    await admin.post(path+'/review').send({action:'prepare'}).expect(200);
    for(let i=0;i<3;i++) await admin.post(path+'/review').send({action:'continue'}).expect(200);
    await admin.get(path+'/project/o1').expect(404);
    const review = await admin.get(path+'/review').expect(200);
    expect(review.body.state).toBe('review');
    await admin.post(path+'/review').send({action:'publish',revision:review.body.revision}).expect(200);
    const detail = (await admin.get(path+'/project/o1').expect(200)).body;
    expect(detail.related.map((x:Row)=>x.kind)).toEqual(['change','client','opportunity','quote','quote','service']);
    const quote = (await admin.get(path+'/quote/q1').expect(200)).body;
    expect(quote.localHref).toContain('qt1');
    expect(JSON.stringify(quote)).not.toContain('sig=fixture');
    const limited = (await manager.get(path+'/project/o1').expect(200)).body;
    expect(limited.data.payments).toBeUndefined();
    expect(limited.data.purchaseOrders).toBeUndefined();
    await manager.get(quote.files[0].href).expect(403);
  });

  it('uses exact archived amounts only on permitted, published, ID-matched reads and keeps revisions intact', async () => {
    const session = await loggedIn('admin@example.invalid');
    await beginSnapshot(db, actor);
    for (let i = 0; i < 3; i++) await nextBatch(db);
    await publishHistory(db, actor, '9');
    // Use a complete imported line set on both quotes for the agent workspace.
    await db.execute(sql`update proposals.quotes set content=(select content from proposals.quotes where dtools_id='q2') where id='qt1'`);
    const mint = async (scopes: string[]) => (await session.post('/api/admin/tokens')
      .send({ name: 'Fixture', userId: actor, scopes }).expect(201)).body.token;
    const token = await mint(['proposals:read', 'crm:read']);
    const call = async (name: string, args: object, key = token) => (await request(app)
      .post('/api/agent/tools/proposals_' + name).set('Authorization', 'Bearer ' + key).send(args).expect(200)).body.result;
    const view = async () => (await session.get('/api/proposals/workspace').expect(200)).body.quotes
      .find((q: { id: string }) => q.id === 'qt1');
    const seed = async (price: number, id = 'q1', published = true) => {
      const payload = seal({ id, version: 4, state: 'Accepted', price, secret: 'never disclose' });
      await db.execute(sql`update proposals.dt_history set payload=${payload}, published=${published} where source_id='q1'`);
    };
    await db.execute(sql`update proposals.quotes set status='presented' where id='qt1'`);
    await seed(42, 'other');
    expect((await view()).original).toBeUndefined();
    await seed(42, 'q1', false);
    expect((await view()).original).toBeUndefined();
    await seed(0);
    expect((await view()).original.totalCents).toBe(0);
    await seed(-19.53);
    const original = { totalCents: -1953, localVersion: 1, localStatus: 'presented', sourceId: 'q1' };
    expect(await view()).toMatchObject({ status: 'accepted', version: 4, original });
    const ws = await call('workspace', {});
    expect(JSON.stringify(ws)).not.toContain('never disclose');
    expect(ws.proposals).toContainEqual(expect.objectContaining({ id: 'qt1', editable: false, original, totalCents: -1953 }));
    const args = { quoteId: 'qt1' };
    expect(await call('history', args)).toMatchObject({ quoteStatus: 'accepted', original });
    expect(await call('proposal', args)).toMatchObject({ quote: { original }, totals: { totalCents: -1953 },
      previewPath: '/history/quote/q1', customerDocument: null, recalculatedTotals: { totalCents: 15000 } });
    const limited = await call('proposal', args, await mint(['proposals:read']));
    expect(limited.quote.original).toBeUndefined();
    expect(limited.quote).toMatchObject({ version: 1, status: 'presented' });
    expect((await db.execute(sql`select version::int, status, total_cents::int from proposals.quotes where id='qt1'`)).rows)
      .toEqual([{ version: 1, status: 'presented', total_cents: 500 }]);
  });

  it('rejects a truncated source directory before staging anything', async () => {
    get.mockResolvedValueOnce({ projects: [project], totalProjects: 2 });
    await expect(beginSnapshot(db, actor)).rejects.toThrow(/partial list/i);
    expect((await db.execute(sql`select id from proposals.dt_history_run`)).rows).toHaveLength(0);
  });

  it('retains a conflicting document for review without creating or replacing a local proposal', async () => {
    setDToolsGet(async (path, query) => {
      const record = await source(path, query);
      return path === '/Quotes/GetQuote' && query.id === 'q2' ? { ...record as object, number: 'Q-1' } : record;
    });
    await beginSnapshot(db, actor);
    await nextBatch(db);
    await nextBatch(db);
    await nextBatch(db);
    const summary = await publishHistory(db, actor, '9');
    expect(summary.newQuotes).toEqual([]);
    expect(summary.reviews).toHaveLength(1);
    expect((await db.execute(sql`select id,dtools_id from proposals.quotes`)).rows).toEqual([{ id: 'qt1', dtools_id: 'q1' }]);
    expect((await db.execute(sql`select local_id,note from proposals.dt_history where published and source_id='q2'`)).rows)
      .toEqual([{ local_id: null, note: expect.stringMatching(/existing proposal/i) }]);
  });
});
