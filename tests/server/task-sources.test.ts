import { expect, it } from 'vitest';
import request from 'supertest';
import { indexRevision, resolveRule, taskSourceInput, taskSources } from '../../server/rules/task-sources';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

it('routes all 179 known aliases directly without turning goals, exceptions or practice into owner decisions', () => {
  const list = Array.from({ length: 179 }, (_, i) => resolveRule(i + 1)!);
  expect(list.every(Boolean)).toBe(true);
  expect(list.filter(r => r.read !== r.requested)).toHaveLength(34);
  for (const r of list) {
    expect(resolveRule(Number(r.read.slice(1)))).toEqual({ ...r, requested: r.read });
  }
  expect(resolveRule(42)).toMatchObject({ source: 'finance', read: 'S41' });
  expect(resolveRule(173)).toMatchObject({ source: 'access', read: 'S50' });
  expect(resolveRule(83)?.kind).toBe('conditional_role');
  expect(resolveRule(107)?.kind).toBe('goal');
  expect(resolveRule(178)?.kind).toBe('operating_practice');
  expect(resolveRule(179)).toEqual({ requested: 'S179', read: 'S179', kind: 'instruction', source: 'shared' });
  expect(resolveRule(180)).toBeNull();
});

it('keeps S164 and its S179 addition together and refuses the former index revision', async () => {
  const task = 'owner_question';
  const prior = await taskSources(db, { task, indexEditedAt: '2026-12-25T12:51:48.689Z' });
  expect(prior).toMatchObject({ requiresNewLookup: true, index: { comparison: 'changed' } });
  expect(prior.sources.flatMap(s => s.references)).toEqual([]);
  const current = await taskSources(db, { task, indexEditedAt: '2026-12-27T22:43:07.619Z' });
  expect(current).toMatchObject({ requiresNewLookup: false, authorizesAction: false, liveNotionChecked: false,
    index: { comparison: 'matches_supplied_timestamp' } });
  const shared = current.sources.find(s => s.url.endsWith('3f0ef63881a68122a3a4e54ba577bf82'));
  expect(shared?.references.map(r => r.read)).toEqual(expect.arrayContaining(['S164', 'S179']));
});

it('rejects a changed index and never treats a client timestamp as approval or a live Notion read', async () => {
  const stale = await taskSources(db, { task: 'crew_plan', ruleId: 'S42', indexEditedAt: '2027-06-12T10:12:13.456Z' });
  expect(stale).toMatchObject({ requiresNewLookup: true, authorizesAction: false, liveNotionChecked: false, index: { comparison: 'changed' } });
  expect(stale.sources.flatMap(s => s.references)).toEqual([]);
  const unknown = await taskSources(db, { task: 'handoff', ruleId: 'S180' });
  expect(unknown).toMatchObject({ unknownRule: 'S180', requiresNewLookup: true });
  const same = await taskSources(db, { task: 'payroll_review', ruleId: 'S42', indexEditedAt: indexRevision });
  expect(same).toMatchObject({ liveNotionChecked: false, authorizesAction: false, index: { comparison: 'matches_supplied_timestamp' } });
  expect(same.sources.flatMap(r => r.references)).toContainEqual(expect.objectContaining({ requested: 'S42', read: 'S41' }));
});

it('returns task-specific navigation to administrators only, using current setting metadata without private bodies', async () => {
  await resetDb();
  const admin = await createUser({ role: 'admin', email: 'admin@example.com' });
  const tech = await createUser({ role: 'technician', email: 'tech@example.com' });
  const session = await loggedIn(admin.email);
  const token = async (userId: string, scope: string) => (await session.post('/api/admin/tokens')
    .send({ name: 'Directory fixture', userId, scopes: [scope] }).expect(201)).body.token as string;
  const allowed = await token(admin.id, 'core:read');
  const techKey = await token(tech.id, 'core:read');
  const denied = await token(admin.id, 'crm:read');
  const name = 'business_task_sources';
  const rpc = async (t: string, method: string, params = {}) => (await request(app).post('/mcp')
    .set('Authorization', 'Bearer ' + t).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params }).expect(200)).body.result;
  const rest = (t: string, body: object) => request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + t).send(body);
  for (const t of [allowed, techKey, denied]) {
    const list = (await rpc(t, 'tools/list')).tools as { name: string }[];
    expect(list.some(x => x.name === name)).toBe(t === allowed);
  }
  for (const t of [techKey, denied]) await rest(t, { task: 'purchasing' }).expect(403);
  for (const invalid of [{}, { task: 'other' }, { task: 'crew_plan', url: 'https://example.com' },
    { task: 'proposal_release', approve: true }, { task: 'crew_plan', ruleId: '42' }]) await rest(allowed, invalid).expect(400);
  const sources = await Promise.all(taskSourceInput.task.options.map(task => taskSources(db, { task })));
  expect(sources.length).toBeGreaterThanOrEqual(9);
  for (const route of sources) {
    expect(route.authorizesAction).toBe(false);
    expect(route.index.comparison).toBe('unverified');
    expect(route.sources.every(s => /^https:\/\/app\.notion\.com\/p\/[a-f0-9]{32}$/.test(s.url))).toBe(true);
    expect(route.sources.flatMap(s => s.references).every(ref => !!ref.read)).toBe(true);
  }
  const args = { task: 'owner_question' };
  const r = await rpc(allowed, 'tools/call', { name, arguments: args });
  expect(JSON.parse(r.content[0].text)).toEqual((await rest(allowed, args).expect(200)).body.result);
  const buying = (await rest(allowed, { task: 'purchasing' }).expect(200)).body.result;
  expect(buying.authorizesAction).toBe(false);
  expect(buying.verify).toMatch(/supplier history.*missing receipt.*confirmedNotSubmitted.*before submission/);
  expect(buying.verify).toMatch(/lineId.*actual supplier model.*warehouse check/);
  const change = (await rest(allowed, { task: 'change_order' }).expect(200)).body.result;
  expect(change).toMatchObject({ authorizesAction: false, liveNotionChecked: false,
    softwareSettings: [{ section: 'laborRates', tool: 'business_rules_get' }] });
  expect(change.verify).toMatch(/field or office.*changeOrderTechnicianCents.*changeOrderTechnicianCap.*labor unit.*owner.*sourceItemId.*revisedById.*client signature/);
  const ids = change.sources.flatMap((s: {references: Array<{read:string}>}) => s.references.map(ref => ref.read));
  expect(ids).toEqual(expect.arrayContaining(['S55','S65','S122','S135','S147']));
  const oldIndex = await taskSources(db, { task: 'change_order', indexEditedAt: '2022-01-01T12:00:00.000Z' });
  expect(oldIndex.requiresNewLookup).toBe(true);
  expect(oldIndex.sources.flatMap(s => s.references)).toEqual([]);
  expect(buying.softwareSettings).toContainEqual({
    section: 'purchaseApproval', tool: 'business_rules_get', updatedAt: null, usesDefault: true,
  });
  expect(JSON.stringify(buying)).not.toMatch(/neverWithoutApproval|postalCode|customerId|accessToken/);
});
