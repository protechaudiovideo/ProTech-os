import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { setDToolsGet, DToolsError } from '../../server/integrations/dtools';
import { seal } from '../../server/lib/seal';
import { advance, scheduledRefresh, setAutomatic, startSync, syncStatus } from '../../server/dtools/refresh';
import { getJobHealth } from '../../server/platform/jobs';

const header = { id: 'O1', clientId: 'C1', stage: 'Quoting', name: 'Theater', price: 800 };
let mode = '';
let calls = 0;
beforeEach(async () => {
  await resetDb();
  mode = '';
  calls = 0;
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('DTOOLS_API_KEY', 'fake');
  vi.stubEnv('DTOOLS_BASIC_AUTH', 'test');
  resetEnvCache();
  await db.execute(sql`insert into proposals.tenants(id,name,company,revision,created_at,updated_at)
    values('protech','Test','{}',1,'2026-12-01','2026-12-01')`);
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,payload,published)
    values ('opportunity','O1','C1',${seal(header)},true)`);
  setDToolsGet(async (path, q) => {
    calls++;
    const project = {
      id: 'P1',
      clientId: 'C1',
      name: 'Media',
      number: 'P-10',
      stage: 'Install',
      price: 700.45,
      systemState: 'Active',
    };
    const opp = { ...header, id: mode === 'wrong' ? 'other' : 'O1', stage: mode === 'won' ? 'Won' : 'Quoting' };
    switch (path.split('/').pop()) {
      case 'GetOpportunities':
        return { opportunities: [opp], totalOpportunities: mode === 'truncated' ? 2 : 1 };
      case 'GetClients':
        return { clients: [{ id: 'C1' }], totalClients: 1 };
      case 'GetProjects':
        return { projects: [project], totalProjects: 1 };
      case 'GetProducts':
        return {
          products: [
            { id: 'SKU', name: 'Receiver', brand: 'Test', unitPrice: 450, model: 'AV', modifiedDate: '2026-11-01' },
          ],
          totalProducts: 1,
        };
      case 'GetServiceContracts':
        return { serviceContracts: [{ id: 'S1', projectId: 'P1' }], totalServiceContracts: 1 };
      case 'GetPurchaseOrders':
        return { purchaseOrders: [{ id: 'PO1' }], totalPurchaseOrders: 1 };
      case 'GetTimeEntries':
        return {
          timeEntries: [
            { projectId: 'P1', hoursWorkedInMinutes: 10 },
            { projectId: 'P1', hoursWorkedInMinutes: 10 },
          ],
          totalTimeEntries: 2,
        };
      case 'GetClient':
        return { id: 'C1', name: 'Joe', type: 'Residential' };
      case 'GetProject':
        return {
          ...project,
          changeOrderIds: ['CH1'],
          payments: [{ id: 'inv1', number: 'I-1', totalAmount: 44.44, paidAmount: 40, status: 'Partial' }],
        };
      case 'GetOpportunity':
        return { ...opp, quoteIds: ['Q1'] };
      case 'GetChangeOrders':
        return [];
      case 'GetChangeOrder':
        return { id: 'CH1', projectId: 'P1', state: 'Approved', price: -19.21 };
      case 'GetQuotes':
        return [{ id: 'Q1', price: 400, version: 1 }];
      case 'GetQuote':
        if (mode === 'retry') throw new DToolsError(503, 'private response');
        return {
          id: q.id,
          opportunityId: 'O1',
          state: mode === 'won' ? 'Accepted' : 'Declined',
          items: [{ id: 1, type: 'Product', name: 'TV', unitPrice: 400, quantity: 1 }],
          number: 'Q-1',
        };
      case 'GetServiceContract':
        return { id: 'S1', projectId: 'P1', status: 'Active', clientId: 'C1' };
      case 'GetPurchaseOrder':
        return { id: 'PO1', products: [{ projectId: 'P1', partNumber: 'AV' }] };
      default:
        throw Error('Unexpected path');
    }
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});
it('resumes one verified source refresh, deduplicates and refreshes approvals without live job or ledger writes', async () => {
  const { email } = await createUser({ email: 'sync@test.example', role: 'admin' });
  const admin = await loggedIn(email);
  const url = '/api/agent/tools/dtools_sync';
  await admin.post(url).send({ action: 'start', extra: true }).expect(400);
  const run = (await admin.post(url).send({ action: 'start' }).expect(200)).body.result.run;
  expect(run.status).toBe('running');
  expect(await startSync(db, 'again')).toBe(run.id);
  await advance(db, 0);
  expect((await syncStatus(db)).run?.counts.client.total).toBe(1);
  await Promise.all([advance(db), advance(db)]);
  const status = await syncStatus(db);
  expect(status.run?.issues).toEqual([]);
  expect(status.run?.status).toBe('complete');
  expect(status.run?.counts).toMatchObject({
    project: { amountCents: 70045 },
    quote: { amountCents: 40000 },
    time: { total: 2 },
    changeOrder: { amountCents: -1921 },
  });
  expect(
    (
      await admin
        .post(url + '_records')
        .send({ kind: 'payment' })
        .expect(200)
    ).body.result.payments,
  ).toMatchObject({ paidCents: 4000, totalCents: 4444 });
  mode = 'won';
  await startSync(db, 'again');
  await advance(db);
  expect((await syncStatus(db)).run?.issues).toEqual([]);
  expect((await db.execute(sql`select status from proposals.quotes`)).rows).toEqual([{ status: 'accepted' }]);
  expect((await db.execute(sql`select stage from proposals.opportunities`)).rows).toEqual([{ stage: 'won' }]);
  expect((await db.execute(sql`select * from proposals.projects`)).rows).toEqual([]);
  expect((await db.execute(sql`select * from core.dtools_archive`)).rows).toEqual([]);
  await admin.post(url).send({ action: 'pause' }).expect(200);
  expect((await syncStatus(db)).automatic).toBe(false);
  const staff = await createUser({ email: 'staff@test.example', role: 'technician' });
  await (await loggedIn(staff.email)).post(url).send({ action: 'start' }).expect(403);
});
it.each(['wrong', 'truncated'])('rejects %s company directories before touching the live workspace', async (v) => {
  mode = v;
  await startSync(db, 'actor');
  await advance(db);
  expect((await syncStatus(db)).run?.status).toBe('failed');
  expect((await db.execute(sql`select * from core.customers`)).rows).toEqual([]);
});
it('ends partial after a bounded retry, preserves the old version, and keeps provider errors private', async () => {
  await startSync(db, 'actor');
  await advance(db);
  mode = 'retry';
  await startSync(db, 'actor');
  await advance(db);
  await advance(db);
  await advance(db);
  const s = await syncStatus(db);
  expect(s.run?.status).toBe('partial');
  expect(s.run?.counts.quote.failed).toBe(1);
  expect(JSON.stringify(s)).not.toContain('private response');
  expect((await db.execute(sql`select status from proposals.quotes`)).rows).toEqual([{ status: 'declined' }]);
});
it('runs daily only after activation and only in production, and honors pause', async () => {
  await scheduledRefresh(db);
  expect(calls).toBe(0);
  vi.stubEnv('VERCEL_ENV', 'production');
  vi.stubEnv('LIVE_DATABASE_URL', process.env.DATABASE_URL);
  resetEnvCache();
  expect((await getJobHealth(db)).find((j) => j.name === 'dtools-refresh')?.active).toBe(true);
  await scheduledRefresh(db);
  expect(calls).toBe(0);
  await setAutomatic(db, true);
  await scheduledRefresh(db);
  expect(calls).toBeGreaterThan(0);
  calls = 0;
  await scheduledRefresh(db);
  expect(calls).toBe(0);
  await setAutomatic(db, false);
  await db.execute(sql`update core.dt_sync_control set next_run=now()`);
  await scheduledRefresh(db);
  expect(calls).toBe(0);
});

it('retains source IDs that disappear and flags them instead of reporting parity', async () => {
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,payload,published)
    values('project','absent',${seal({ id: 'absent' })},true)`);
  await startSync(db, 'actor');
  await advance(db);
  const s = await syncStatus(db);
  expect(s.run?.status).toBe('partial');
  expect(s.run?.issues).toEqual([expect.objectContaining({ id: 'absent', kind: 'project' })]);
  expect(
    (await db.execute(sql`select 1 from proposals.dt_history where source_id='absent' and published`)).rows,
  ).toHaveLength(1);
});
