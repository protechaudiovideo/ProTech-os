import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { expect, it } from 'vitest';
import { apiTokens, userPermissionOverrides, users } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { isRegisteredTool, visibleTools } from '../../server/platform/mcp';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const scope = 'estimating:read';
const feedback = 'proposals_feedback_summary';
const performance = 'proposals_estimate_performance_summary';
const rpc = (token: string, method: string, params = {}) => request(app).post('/mcp')
  .set('Authorization', 'Bearer ' + token).set('Accept', 'application/json, text/event-stream')
  .send({ jsonrpc: '2.0', id: 1, method, params });
const call = (token: string, name: string, args = {}) => rpc(token, 'tools/call', { name, arguments: args });
const list = async (token: string) => (await rpc(token, 'tools/list').expect(200)).body.result.tools;
const denied = async (token: string, name: string, args = {}) => {
  const { body } = await call(token, name, args);
  expect(body.result?.isError || !!body.error, name).toBe(true);
};
async function fixture() {
  await resetDb();
  const owner = await createUser({ role: 'admin', email: 'estimator-admin@example.test' });
  const admin = await loggedIn(owner.email);
  const issue = (scopes: string[], userId = owner.id) => admin.post('/api/admin/tokens')
    .send({ name: 'Estimator reports', userId, scopes });
  return { owner, admin, issue };
}

it('returns strictly numeric totals from the report cohorts and rejects quote-level input and writes', async () => {
  const { admin, issue } = await fixture();
  expect((await admin.get('/api/admin/tokens').expect(200)).body.availableScopes).toContain(scope);
  const { token } = (await issue([scope]).expect(201)).body;
  const tools = await list(token);
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual([performance, feedback]);
  for (const tool of tools) {
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.inputSchema).toMatchObject({ properties: {}, additionalProperties: false });
    await denied(token, tool.name, { quoteId: 'PRIVATE-1' });
    await denied(token, tool.name, { decision: 'approved' });
  }
  await db.execute(sql`
    insert into proposals.tenants(id,name,company,created_at,updated_at) values ('protech','PRIVATE','{}','today','today');
    insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
      values ('c1','protech','PRIVATE',1,'today','today'),('c2','protech','PRIVATE',1,'today','today');
    insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values ('o1','protech','c1','PRIVATE','proposal',1,'today','today'),('o2','protech','c2','PRIVATE','proposal',1,'today','today');
    insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('q1','protech','o1','PRIVATE-1',1,'open','','{}',1,'today','today'),
             ('q2','protech','o2','PRIVATE-2',1,'open','','{}',1,'today','today');
    insert into proposals.estimating_baselines(quote_id,origin_id,lines,corrections,revision)
      select id,id,'[]','[{"kind":"swap","key":"PRIVATE","summary":"PRIVATE"}]',1 from proposals.quotes;
    insert into proposals.estimating_decisions(tenant_id,pattern_key,decision,summary,revision)
      values ('protech','PRIVATE-previous','approved','PRIVATE',1);
    insert into proposals.estimating_performance(quote_id,basis,outcome,reviewed_at)
      values ('q1','{"systems":["PRIVATE"]}','{"changes":["PRIVATE"],"deltaCents":196400}',now()),
             ('q2','{"systems":["PRIVATE"]}','{"changes":[],"deltaCents":0}',null);
  `);
  const read = async (name: string) => {
    const { body } = await call(token, name).expect(200);
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE|196400/);
    return JSON.parse(body.result.content[0].text);
  };
  expect(await read(feedback)).toEqual({ tracked: 2, recurring: 1, pending: 1, approved: 1, rejected: 0 });
  expect(await read(performance)).toEqual({
    tracked: 2, pending: 1, reviewed: 1, unchanged: 0, material: 1, sent: 0, accepted: 0,
    weekly: { reviewed: 1, unchanged: 0, material: 1 },
    first20Presentations: { reviewed: 1, unchanged: 0, material: 1, remaining: 19 },
  });
  for (const name of ['core_whoami', 'proposals_feedback', 'proposals_estimate_performance', 'proposals_snapshot',
    'consultations_draft', 'proposals_sandbox_estimate', 'proposals_catalog_library_add', 'proposals_rehearse_estimate',
    'job_communication_draft', 'proposals_delete_opportunity']) {
    expect(isRegisteredTool(name), name).toBe(true);
    await denied(token, name);
  }
  for (const url of ['/api/agent/tools', '/api/auth/me', '/api/proposals/os/feedback', '/api/proposals/os/feedback/performance']) {
    await request(app).get(url).set('Authorization', 'Bearer ' + token).expect(403);
  }
  for (const url of ['/api/proposals/os/feedback/decision', '/api/agent/tools/' + feedback, '/api/admin/tokens']) {
    await request(app).post(url).set('Authorization', 'Bearer ' + token).send({}).expect(403);
  }
  // A malformed historical record must never surface the database or record details.
  await db.execute(sql`update proposals.estimating_performance set outcome='{"changes":null}' where quote_id='q1'`);
  const error = (await call(token, performance)).body.result;
  expect(error.isError).toBe(true);
  expect(error.content[0].text).toBe('Estimating summary unavailable.');
});

it('counts the first 20 retained presentations once per opportunity, independently of the latest drafts', async () => {
  const { admin, issue } = await fixture();
  const { token } = (await issue([scope]).expect(201)).body;
  const readCounts = async () => {
    const { body } = await call(token, performance).expect(200);
    expect(JSON.stringify(body)).not.toMatch(/PRIVATE|Scope|q-repeat/);
    return JSON.parse(body.result.content[0].text).first20Presentations;
  };
  expect(await readCounts()).toEqual({ reviewed: 0, unchanged: 0, material: 0, remaining: 20 });
  await db.execute(sql`
    insert into proposals.tenants(id,name,company,created_at,updated_at) values ('protech','PRIVATE','{}','today','today');
    insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
      values ('c1','protech','PRIVATE',1,'today','today');
    insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at,deleted_at)
      select 'o'||i,'protech','c1','PRIVATE','proposal',1,'today','today',case when i=0 then now() end
      from generate_series(0,22) i;
    insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      select 'q'||i,'protech','o'||i,'PRIVATE-'||i,1,'open','','{}',1,'today','2027-02-01T12:00Z'
      from generate_series(0,22) i;
    insert into proposals.estimating_performance(quote_id,basis,outcome,reviewed_at)
      select 'q'||i,'{"systems":["PRIVATE"]}',
        jsonb_build_object('changes',case when i in (1,20,22) then '["Scope"]'::jsonb else '[]'::jsonb end,'deltaCents',0),
        case when i<22 then timestamptz '2027-01-01 12:00Z' + i * interval '1 day' end
      from generate_series(0,22) i;
    insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('q-repeat','protech','o1','PRIVATE-repeat',2,'open','','{}',1,'today','2027-02-02T12:00Z');
    insert into proposals.estimating_performance(quote_id,basis,outcome,reviewed_at)
      values ('q-repeat','{"systems":[]}','{"changes":[],"deltaCents":0}','2027-02-02T12:00Z');
  `);
  const expected = { reviewed: 20, unchanged: 18, material: 2, remaining: 0 };
  expect(await readCounts()).toEqual(expected);
  const { body } = await admin.get('/api/proposals/os/feedback/performance').expect(200);
  expect(body).toMatchObject({ tracked: 22, reviewed: 21, pending: 1, first20Presentations: expected });
  expect(body.recent).toHaveLength(20);
  expect(body.recent.slice(0, 2)).toMatchObject([{ quoteId: 'q22', reviewedAt: null }, { quoteId: 'q21' }]);
  await db.execute(sql`update proposals.opportunities set deleted_at=null where id='o0'`);
  expect(await readCounts()).toEqual({ reviewed: 20, unchanged: 19, material: 1, remaining: 0 });
});

it('keeps reports separate from every other scope including existing and malformed wildcard credentials', async () => {
  const { owner, admin, issue } = await fixture();
  const principal = (await loadPrincipal(db, owner.id))!;
  expect(visibleTools(principal).map(t => t.name)).not.toContain(feedback);
  const { token, id } = (await issue([scope]).expect(201)).body;
  await admin.post('/api/admin/tokens/' + id + '/scheduling').send({ enabled: true }).expect(409);
  for (const other of ['*', '*:read', '*:write', 'proposals:write', 'proposals:read', 'core:read', 'bridge:read', 'dispatch:write', scope]) {
    if (other !== scope) {
      const names = visibleTools({ ...principal, via: 'token', scopes: [other] }).map(t => t.name);
      expect(names).not.toContain(feedback);
      expect(names).not.toContain(performance);
    }
    const scopes = [other, scope];
    await issue(scopes).expect(400);
    expect(visibleTools({ ...principal, via: 'token', scopes })).toEqual([]);
    await db.update(apiTokens).set({ scopes }).where(eq(apiTokens.id, id));
    await rpc(token, 'tools/list').expect(403);
  }
});

it('requires a signed-in admin to issue, rechecks manage access and limits performance to admins', async () => {
  const { issue } = await fixture();
  const user = await createUser({ role: 'technician', email: 'estimator-manager@example.test' });
  await issue([scope], user.id).expect(400);
  await db.insert(userPermissionOverrides).values({ userId: user.id, module: 'proposals', level: 'manage' });
  const manager = await loggedIn(user.email);
  await manager.post('/api/admin/tokens').send({ userId: user.id, name: 'Manager', scopes: [scope] }).expect(403);
  const { token } = (await issue([scope], user.id).expect(201)).body;
  expect(await list(token)).toMatchObject([{ name: feedback }]);
  expect(JSON.parse((await call(token, feedback)).body.result.content[0].text).tracked).toBe(0);
  await denied(token, performance);
  await db.update(userPermissionOverrides).set({ level: 'edit' }).where(eq(userPermissionOverrides.userId, user.id));
  expect(await list(token)).toEqual([]);
  await denied(token, feedback);
  await db.update(users).set({ isActive: false }).where(eq(users.id, user.id));
  await rpc(token, 'tools/list').expect(401);
});
