import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { connectMembers, connectRecaps, connectReviewCopies, connectSessions, customers, projects, properties } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { jobIntakes } from '../../server/intake/sites';
import { seal } from '../../server/lib/seal';
import { portalFor } from '../../server/proposals/portal/tokens';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const name = 'connect_status';
const endpoint = '/api/agent/tools/' + name;
const host = 'host@example.test';
const manager = 'manager@example.test';
const other = 'other@example.test';

beforeEach(async () => {
  vi.stubEnv('CONNECT_ENABLED', 'true');
  vi.stubEnv('CONNECT_PRIVATE_ROUTING', 'true');
  vi.stubEnv('CONNECT_ALLOWED_EMAILS', [host, manager, other].join(','));
  vi.stubEnv('CONNECT_HOST_EMAILS', [host, manager].join(','));
  vi.stubEnv('CONNECT_RETENTION_DAYS', '30');
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  await resetDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function setup() {
  const owner = await createUser({ role: 'admin', email: host });
  const admin = await loggedIn(host);
  async function issue(userId = owner.id, ...scopes: string[]) {
    const { body } = await admin.post('/api/admin/tokens')
      .send({ userId, scopes: scopes.length ? scopes : ['crm:read'], name: 'Setup check' }).expect(201);
    return 'Bearer ' + body.token;
  }
  return { admin, issue, owner };
}

const rpc = (auth: string, method: string, params = {}) =>
  request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method, params });
const call = (auth: string, input = {}) => request(app).post(endpoint).set('Authorization', auth).send(input);
const connectTools = (tools: { name: string }[]) => tools.filter(t => t.name.startsWith('connect_'));

it('offers an empty-input setup check on both transports with no private fields or write capabilities', async () => {
  const { issue } = await setup();
  const auth = await issue();
  const mcp = (await rpc(auth, 'tools/list').expect(200)).body.result.tools;
  const rest = (await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200)).body;
  expect(connectTools(mcp)).toEqual([expect.objectContaining({ name, annotations: { readOnlyHint: true } })]);
  expect(connectTools(rest)).toEqual([expect.objectContaining({ name, module: 'crm', access: 'read' })]);
  const expected = {
    enabled: true, privateRoutingEnabled: true, retentionConfigured: true,
    encryptionConfigured: true, outboundEnabled: false,
  };
  const result = (await rpc(auth, 'tools/call', { name, arguments: {} }).expect(200)).body.result;
  expect(JSON.parse(result.content[0].text)).toEqual(expected);
  await call(auth).expect(200, { result: expected });
  const extra = { sessionId: randomUUID() };
  await call(auth, extra).expect(400);
  expect((await rpc(auth, 'tools/call', { name, arguments: extra })).body.result.isError).toBe(true);
  vi.stubEnv('CONNECT_ENABLED', 'false');
  vi.stubEnv('CONNECT_RETENTION_DAYS', undefined);
  resetEnvCache();
  await call(auth).expect(200, { result: { ...expected, enabled: false, retentionConfigured: false } });
});

it('requires CRM read access and an admin on both lists at discovery and invocation', async () => {
  const { admin, issue } = await setup();
  const pm = await createUser({ role: 'project_manager', email: manager });
  const second = await createUser({ role: 'admin', email: other });
  await admin.post(endpoint).send({}).expect(403);
  await call(await issue(undefined, 'crm:write')).expect(200);
  for (const auth of [await issue(pm.id), await issue(second.id), await issue(undefined, 'core:read')]) {
    expect(connectTools((await rpc(auth, 'tools/list').expect(200)).body.result.tools)).toEqual([]);
    await call(auth).expect(403);
  }
  const auth = await issue();
  await call(auth).expect(200);
  vi.stubEnv('CONNECT_ALLOWED_EMAILS', other);
  resetEnvCache();
  await call(auth).expect(403);
  const mirror = await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200);
  expect(connectTools(mirror.body)).toEqual([]);
  const denied = (await rpc(auth, 'tools/call', { name, arguments: {} })).body;
  expect(denied.result?.isError || !!denied.error).toBe(true);
});

it('keeps private session details out of CRM tools, staff search, and the same job’s client portal', async () => {
  const { issue, owner } = await setup();
  const reader = await createUser({ role: 'project_manager', email: manager });
  const employee = await loggedIn(reader.email);
  const auth = await issue(owner.id, 'core:read', 'crm:read');
  const [customer] = await db.insert(customers).values({ displayName: 'Hillside' }).returning();
  const customerId = customer.id;
  const [site] = await db.insert(properties).values({ customerId, address1: '8 Green Lane' }).returning();
  const [job] = await db.insert(projects).values({ customerId, propertyId: site.id, name: 'Den audio' }).returning();
  const jobId = job.id;
  const { token } = await portalFor(db, jobId, customerId, owner.id);
  const portal = '/api/public/portal/' + token;
  const purpose = 'PrivateWalkthrough';
  const tool = async (toolName: string, input: object) => (await request(app)
    .post('/api/agent/tools/' + toolName).set('Authorization', auth).send(input).expect(200)).body.result;
  const projection = async () => ({
    job: await tool('crm_get_job_summary', { jobId }),
    client: await tool('crm_get_customer', { customerId }),
    activity: await tool('core_search_activity', { module: 'crm' }),
    portal: (await request(app).get(portal).expect(200)).body,
    status: (await call(auth).expect(200)).body.result,
  });
  const before = await projection();
  expect(before.portal.job.name).toBe(job.name);
  const source = { kind: 'proposal' as const, id: 'qt_example', version: 2 };
  const [session] = await db.insert(connectSessions).values({
    jobId, customerId, propertyId: site.id, propertyKey: (await jobIntakes(db, jobId)).propertyKey!,
    ownerId: owner.id, ownerEmail: host, requestId: randomUUID(), requestHash: randomUUID(),
    purpose, roomId: '81234567891', sealedJoin: seal('https://zoom.us/j/81234567891?pwd=private'),
    scope: 'screen', call: 'ended', capture: 'stopped', recap: 'ready', sources: [source],
  }).returning();
  await db.insert(connectMembers).values({ sessionId: session.id, userId: owner.id, email: host, role: 'owner' });
  await db.insert(connectRecaps).values({
    sessionId: session.id, ownerEmail: host, meetingId: 'private-meeting', basis: 'room',
    status: 'ready', sealedRecap: seal({ summary: purpose, actions: ['Private review'] }),
  });
  const [copy] = await db.insert(connectReviewCopies).values({
    sessionId: session.id, userId: owner.id, requestId: randomUUID(), version: 1,
    pageKey: { ...source, pageId: 'scope-0' }, strokes: [],
    sourcePage: {
      source: { ...source, canSave: true, name: purpose, label: 'v2' },
      page: { id: 'scope-0', name: purpose, rooms: [] },
      content: { kind: 'proposal', scope: purpose, items: [] },
    },
  }).returning();
  expect(await projection()).toEqual(before);
  expect((await employee.get('/api/search?q=' + purpose).expect(200)).body.results).toEqual([]);
  expect((await tool('core_search', { query: purpose, types: ['customer', 'job'] })).groups).toEqual([]);
  await employee.get('/api/files/' + copy.id).expect(404);
  await request(app).get(portal + '/signed/' + copy.id).expect(404);
});
