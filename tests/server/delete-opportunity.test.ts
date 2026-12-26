import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, customers } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { customerProposals } from '../../server/crm/hub';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { seal } from '../../server/lib/seal';
import { visibleTools } from '../../server/platform/mcp';
import { setProposalsContext } from '../../server/proposals';
import { DRAFTER_PRINCIPAL } from '../../server/proposals/consultations/materialize';
import { newProposalForCustomer } from '../../server/proposals/os/actions';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { getOpportunity, getQuote, getTenant } from '../../server/proposals/services/repo';
import { executeMutation } from '../../server/proposals/services/workspace';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const tool = 'proposals_delete_opportunity';
const path = '/api/agent/tools/' + tool;
beforeEach(async () => {
  await resetDb();
  setProposalsContext(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup() {
  const user = await createUser({ email: 'owner@example.org', role: 'admin' });
  const [customer] = await db.insert(customers).values({ displayName: 'Demo' }).returning();
  const customerId = customer!.id;
  const { ctx, tenantId } = await os();
  const { opportunityId, quoteId, clientId } = await newProposalForCustomer(db, DRAFTER_PRINCIPAL, {
    customerId, name: 'Theater',
  });
  const expectedRev = Number((await getOpportunity(ctx.db, tenantId, opportunityId))!.rev);
  const token = 'ptos_' + randomBytes(32).toString('hex');
  await db.insert(apiTokens).values({
    name: 'Admin', tokenHash: sha256(token), tokenPrefix: token.slice(0,12),
    userId: user.id, scopes: ['proposals:write'],
  });
  const post = (args: object = {}) => request(app).post(path)
    .set('Authorization', 'Bearer ' + token).send({ opportunityId, expectedRev, ...args });
  return { ctx, tenantId, user, customerId, opportunityId, clientId, quoteId, expectedRev, post };
}

it('limits discovery to non-device administrators with proposal management and write access', async () => {
  const { user, post, opportunityId, expectedRev } = await setup();
  const admin = (await loadPrincipal(db, user.id))!;
  const includes = (overrides: Partial<typeof admin>) =>
    visibleTools({ ...admin, ...overrides }).some(t => t.name === tool);
  expect(includes({})).toBe(true);
  expect(includes({ via: 'device' })).toBe(false);
  expect(includes({ isAdmin: false })).toBe(false);
  expect(includes({ access: { proposals: 'edit' } })).toBe(false);
  expect(includes({ via: 'token', scopes: ['proposals:read'] })).toBe(false);
  await post({ force: true }).expect(400);
  await post({ expectedRev: expectedRev + 1 }).expect(409);
  await post({ confirmation: 'a'.repeat(64) }).expect(409);
  const session = await loggedIn(user.email);
  const preview = await session.post(path).send({ opportunityId, expectedRev }).expect(200);
  expect(preview.body.result).toMatchObject({ name: 'Theater', clientName: 'Demo', versions: 1, deleted: false });
});

it('rechecks all proposals, removes the opportunity once and retains CRM, history and audit evidence', async () => {
  const { ctx, tenantId, post, user, customerId, clientId, opportunityId, quoteId } = await setup();
  const revision = async () => Number((await getTenant(ctx.db, tenantId)).revision);
  const old = (await post().expect(200)).body.result;
  expect(old).toMatchObject({ deleted: false, imported: false, versions: 1 });
  expect(await getOpportunity(ctx.db, tenantId, opportunityId)).toBeTruthy();
  const other = await executeMutation(ctx, systemPrincipal(tenantId, 'Test'), {
    command: { type: 'quote.duplicate', quoteId }, revision: await revision(),
  });
  await post({ confirmation: old.confirmation }).expect(409);
  const preview = (await post().expect(200)).body.result;
  expect(preview.versions).toBe(2);
  await db.execute(sql`update proposals.quotes set rev=rev+1 where id=${quoteId}`);
  await post({ confirmation: preview.confirmation }).expect(409);
  const { confirmation } = (await post().expect(200)).body.result;
  const session = await loggedIn(user.email);
  const list = async () => (await session.post('/api/agent/tools/proposals_workspace').send({ opportunityId }).expect(200)).body.result;
  expect((await list()).opportunities).toEqual([expect.objectContaining({ id: opportunityId, rev: expect.any(Number) })]);
  const search = async () => (await session.get('/api/search?q=Theater').expect(200)).body.results;
  expect(await search()).toContainEqual(expect.objectContaining({ type:'proposal' }));
  const before = await revision();
  const responses = await Promise.all([post({ confirmation }), post({ confirmation })]);
  expect(responses.map(r => r.status).sort()).toEqual([200,404]);
  expect(responses.find(r => r.status === 200)?.body.result.deleted).toBe(true);
  expect(await revision()).toBe(before + 1);
  expect(await list()).toMatchObject({ opportunities: [], proposals: [] });
  expect(await search()).not.toContainEqual(expect.objectContaining({ type:'proposal' }));
  expect(await getOpportunity(ctx.db, tenantId, opportunityId)).toBeNull();
  expect(await getQuote(ctx.db, tenantId, quoteId)).toBeNull();
  expect(await getQuote(ctx.db, tenantId, other.selectedId!)).toBeNull();
  expect((await db.execute(sql`select id from proposals.quotes where opportunity_id=${opportunityId}`)).rows).toHaveLength(2);
  expect(await customerProposals(db, customerId)).toMatchObject({ clients: [{ id: clientId }], opportunities: [] });
  expect((await db.execute(sql`select actor_user_id,entity_id from core.audit_log
    where action='proposals.delete_opportunity'`)).rows).toEqual([{ actor_user_id: user.id, entity_id: opportunityId }]);
});

it('blocks a win, accepted quote, new public link, active consultation or project even after preview', async () => {
  const { post, quoteId, opportunityId } = await setup();
  const preview = (await post().expect(200)).body.result;
  const blocked = () => post({ confirmation: preview.confirmation }).expect(409);
  await db.execute(sql`update proposals.opportunities set stage='won' where id=${opportunityId}`);
  await blocked();
  await db.execute(sql`update proposals.opportunities set stage='estimating' where id=${opportunityId}`);
  await db.execute(sql`update proposals.quotes set status='accepted' where id=${quoteId}`);
  await post().expect(409);
  await db.execute(sql`update proposals.quotes set status='open' where id=${quoteId}`);
  await db.execute(sql`insert into proposals.publications(id,tenant_id,quote_id,quote_number,quote_version,
    fingerprint,document,created_at,shared_at) values('pub','protech',${quoteId},'Q-01',1,'abc','{}','today','today')`);
  await post().expect(409);
  await db.execute(sql`update proposals.publications set shared_at=null`);
  await db.execute(sql`insert into proposals.consultations(title,source,status,quote_id,opportunity_id)
    values('Test','plaud','drafting',${quoteId},${opportunityId})`);
  await post().expect(409);
  await db.execute(sql`update proposals.consultations set status='draft_ready'`);
  await post().expect(200);
  await db.execute(sql`insert into core.projects(id,name,number) values(gen_random_uuid(),'Demo','P-01')`);
  await db.execute(sql`update proposals.opportunities set core_project_id=(select id from core.projects limit 1)`);
  await post().expect(409);
});

it('keeps D-Tools IDs and rejects a held acceptance even when the local quote remains open', async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  resetEnvCache();
  const { post, opportunityId, user, quoteId } = await setup();
  await db.execute(sql`update proposals.opportunities set source='dtools',dtools_id='external' where id=${opportunityId}`);
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,local_id,payload,published)
    values ('opportunity','external',${opportunityId},${seal({id:'external',stage:'Quoting'})},true)`);
  const { imported, confirmation } = (await post().expect(200)).body.result;
  expect(imported).toBe(true);
  await db.execute(sql`insert into proposals.dt_history(kind,source_id,parent_id,payload,published)
    values ('quote','held','external',${seal({id:'held',state:'Accepted'})},true)`);
  await post({ confirmation }).expect(409);
  await db.execute(sql`update proposals.dt_history set payload=${seal({id:'held',state:'Draft'})} where kind='quote'`);
  await db.execute(sql`insert into core.projects(name,number,dtools_id) values('Test','P-33','external')`);
  await post().expect(409);
  await db.execute(sql`update core.projects set dtools_id=null where dtools_id='external'`);
  await db.execute(sql`update proposals.dt_history set local_id=${quoteId} where kind='quote'`);
  const session = await loggedIn(user.email);
  const history = '/api/proposals/os/history';
  expect((await session.get(history+'/quote/held').expect(200)).body.localHref).toContain(quoteId);
  const fresh = (await post().expect(200)).body.result;
  await post({ confirmation: fresh.confirmation }).expect(200);
  expect((await session.get(history+'/quote/held').expect(200)).body.localHref).toBeNull();
  expect((await session.get(history).expect(200)).body).toEqual([
    expect.objectContaining({kind:'opportunity',localId:null}), expect.objectContaining({kind:'quote',localId:null}),
  ]);
  expect((await db.execute(sql`select dtools_id from proposals.opportunities where deleted_at is not null`)).rows)
    .toEqual([{ dtools_id: 'external' }]);
  expect((await db.execute(sql`select source_id from proposals.dt_history`)).rows).toHaveLength(2);
});

it('allows deletion before the first quote and keeps the same client’s other opportunity intact', async () => {
  const { post, tenantId, ctx, clientId, opportunityId, quoteId } = await setup();
  const created = await executeMutation(ctx, systemPrincipal(tenantId, 'Test'), {
    revision: Number((await getTenant(ctx.db, tenantId)).revision),
    command: { type: 'opportunity.create', name: 'Accidental duplicate', clientId, stage: 'new' },
  });
  const empty = (await getOpportunity(ctx.db, tenantId, created.selectedId!))!;
  const args = { opportunityId: empty.id, expectedRev: Number(empty.rev) };
  const { confirmation, versions } = (await post(args).expect(200)).body.result;
  expect(versions).toBe(0);
  await post({ ...args, confirmation }).expect(200);
  expect(await getOpportunity(ctx.db, tenantId, empty.id)).toBeNull();
  expect((await getOpportunity(ctx.db, tenantId, opportunityId))?.name).toBe('Theater');
  expect(await getQuote(ctx.db, tenantId, quoteId)).toBeTruthy();
});
