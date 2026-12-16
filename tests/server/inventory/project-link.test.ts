// Ported from the Inventory app's server/integrations/project-link.test.ts (a tsx script with a check()
// counter): the Projects reserved-notes endpoint, reserved-conflict flags and their alert outbox, the outbox
// sender's retry/backoff/signature rules, the test-alert endpoint and the send_test_reserved_conflict_alert
// tool. Every original check is kept with the same meaning, except these, which no longer apply:
//  - snapshotDev()/cleanupDevFixtures() over the Replit dev DB's public schema, and "database: heliumdb": the
//    test database is reset, and the read-only checks now compare snapshots of the `inventory` schema tables.
//  - "The test alert is advertised as an external write tool": the app's own MCP server set openWorldHint;
//    ProTech OS's one MCP endpoint (server/platform/mcp.ts) only sets readOnlyHint, so the openWorldHint part is
//    dropped (readOnlyHint === false and "not offered to viewers" are kept, as inventory_send_test_...).
//  - issueMcpToken() users and the app's /mcp transport: ProTech OS users with bot tokens call the tools as
//    inventory_<name>; "unauthenticated" is a call without a ProTech OS token (401 from ProTech OS).
//  - PROJECTS_API_KEY set to a random key: the receiver is reached as the Projects module reaches it, through
//    Inventory's private server with the in-process key (server/inventory/projects-key.ts).
// Nothing is sent to Gavin (or anywhere off this machine): as in the original, the webhook URL only ever points
// at a receiver on 127.0.0.1 inside this test, and here every other outbound fetch also throws while it runs.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { and, eq, inArray } from 'drizzle-orm';
import { alertOutbox, auditLogs, folders, items, locations, projectDeductionFlags as flags, projectItemInventoryLinks as links } from '@shared/schema/inventory';
import { db } from '../../../server/inventory/db';
import { deliverDueGavinAlerts } from '../../../server/inventory/integrations/gavin-alert-outbox';
import { internalProjectsKey } from '../../../server/inventory/projects-key';
import { internalBase } from '../../../server/inventory';
import { app } from '../helpers';
import { botUser, receiver, resetInventory, snapshotInventory, toolNames } from './support';

const savedEnv = { url: process.env.GAVIN_ALERT_WEBHOOK_URL, secret: process.env.GAVIN_ALERT_WEBHOOK_SECRET };
delete process.env.GAVIN_ALERT_WEBHOOK_URL;
delete process.env.GAVIN_ALERT_WEBHOOK_SECRET;
const realFetch = globalThis.fetch;
const loopbackOnly: typeof fetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`Test refused an outbound request to ${url.hostname}`);
  return realFetch(input, init);
};

const key = internalProjectsKey();
const mockSecret = randomUUID();
const run = `ZZ TEST Project Link ${randomUUID()}`;
const sanusId = '9f04db1c-7a55-4ffc-bce8-f7fa31dac03c';
const knownId = randomUUID();
const availableId = randomUUID();
const servers: Server[] = [];
const ending = 'Not available. Origin unknown. Location unconfirmed';
const plainProject = `${run} Owner`;

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Local test port missing');
  return `http://127.0.0.1:${address.port}`;
}
async function waitFor<T>(read: () => Promise<T>, predicate: (value: T) => boolean) {
  for (let i = 0; i < 120; i++) {
    const value = await read();
    if (predicate(value)) return value;
    await delay(25);
  }
  throw new Error('Timed out waiting for the local delivery');
}
const outboxRow = async (flagId: string) => (await db.select().from(alertOutbox).where(eq(alertOutbox.flagId, flagId)))[0]!;
const deliveryAudits = (flagId: string) => db.select().from(auditLogs).where(and(eq(auditLogs.entityId, flagId), eq(auditLogs.action, 'project_conflict_alert_attempt')));
const notesPath = (ids: string) => `/api/integrations/projects/reserved-notes?${new URLSearchParams({ itemIds: ids })}`;
async function readNotes(ids: string[]) {
  const response = await receiver(notesPath(ids.join(',')));
  expect(response.status).toBe(200);
  return (await response.json()).notes as Record<string, string>;
}
async function deduct(projectItemId: string, itemName: string) {
  const response = await receiver('/api/integrations/projects/deduct', {
    eventId: `${projectItemId}-test`, projectItemId, projectId: run, projectName: `${run} Requester`,
    itemName, quantity: 1, fromStatus: 'Inventory', toStatus: 'Van',
  });
  expect(response.status).toBe(200);
  return response.json();
}
const testAlert = (apiKey?: string) => receiver('/api/integrations/projects/alerts/test', undefined, { method: 'POST', key: apiKey ?? null });

type Post = { raw: Buffer; signature: unknown; idempotency: unknown; method: unknown; contentType: unknown; committed: boolean };
const posts: Post[] = [];
const failures = new Set<string>();
let testReceiverStatus = 204;
let mockUrl = '';
let sanus: typeof items.$inferSelect, known: typeof items.$inferSelect, available: typeof items.$inferSelect;
let link: typeof links.$inferSelect;
let initial: Record<string, string>;
let firstFlag: typeof flags.$inferSelect;

beforeAll(async () => {
  globalThis.fetch = loopbackOnly;
  await resetInventory();
  mockUrl = await listen(createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      const { flagId } = JSON.parse(raw.toString('utf8'));
      const committed = (await db.select().from(flags).where(eq(flags.id, flagId))).length === 1 &&
        (await db.select().from(auditLogs).where(and(eq(auditLogs.entityId, flagId), eq(auditLogs.action, 'project_deduction_reserved_conflict')))).length === 1;
      posts.push({ raw, committed, signature: req.headers['x-hub-signature-256'], idempotency: req.headers['idempotency-key'], method: req.method, contentType: req.headers['content-type'] });
      res.writeHead(flagId.startsWith('TEST-') ? testReceiverStatus : failures.has(flagId) ? 503 : 204).end();
    } catch {
      res.writeHead(500).end();
    }
  }));
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const [name, value] of [['GAVIN_ALERT_WEBHOOK_URL', savedEnv.url], ['GAVIN_ALERT_WEBHOOK_SECRET', savedEnv.secret]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Projects reserved notes and reserved-conflict alerts (project-link)', () => {
  it('reserved notes: key and batch checks, exact source-ID matching, plain-text notes, read-only', async () => {
    expect((await snapshotInventory()).alert_outbox!.count, 'Development test refuses to send any pre-existing outbox rows').toBe(0);
    expect((await db.select({ id: items.id }).from(items).where(eq(items.sourceItemId, sanusId))).length, 'The requested Sanus fixture source ID is unused in development').toBe(0);
    // The app's seed has no Projects location; the Projects webhook creates it on first use. Make it here.
    const [projectLocation] = await db.insert(locations).values({ name: 'Projects', type: 'warehouse', slug: 'projects' }).returning();
    const warehouse = (await db.select().from(locations).where(eq(locations.name, 'Warehouse')))[0];
    expect(projectLocation && warehouse, 'Expected development locations').toBeTruthy();
    const [project, stock] = await db.insert(folders).values([
      { locationId: projectLocation!.id, name: `${run} <b>Owner</b>` },
      { locationId: warehouse!.id, name: `${run} Warehouse` },
    ]).returning();
    [sanus, known, available] = (await db.insert(items).values([
      { folderId: project!.id, name: `ZZ TEST Sanus Advanced Tilt 4D Wall Mount ${run.slice(-8)}`, category: 'equipment', quantity: 1, sourceItemId: sanusId, originFolderId: null, projectStatus: 'van' },
      { folderId: project!.id, name: `${run} Tagged Mount`, category: 'equipment', tags: ['MOUNT'], quantity: 2, sourceItemId: knownId, originFolderId: stock!.id, projectStatus: 'inventory' },
      { folderId: stock!.id, name: `${run} Warehouse Item`, category: 'equipment', quantity: 4, sourceItemId: availableId },
    ]).returning()) as [typeof sanus, typeof known, typeof available];
    [link] = (await db.insert(links).values({ projectItemId: sanusId, inventoryItemId: sanus.id, setBy: run }).returning()) as [typeof link];

    expect((await receiver(notesPath(sanusId), undefined, { key: null })).status, 'Notes rejects missing x-api-key').toBe(401);
    expect((await receiver(notesPath(sanusId), undefined, { key: 'invalid' })).status, 'Notes rejects invalid x-api-key').toBe(401);
    // The same through ProTech OS with a signed-in principal but no Projects key: the app's own key check refuses.
    const { token } = await botUser('admin', `${run} key check`);
    expect((await request(app).get(`/api/inventory${notesPath(sanusId).slice('/api'.length)}`).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await receiver(notesPath(Array.from({ length: 201 }, (_, i) => `test-${i}`).join(',')))).status, 'Notes rejects a batch over 200 IDs').toBe(400);

    const notesBefore = await snapshotInventory();
    initial = await readNotes([sanusId, knownId, availableId, sanus.name, randomUUID(), sanusId.toUpperCase(), sanusId]);
    expect(Object.keys(initial).length === 3 && initial[availableId] === 'Available',
      'Only exact source IDs match; no name, case-insensitive, duplicate or missing-ID entries').toBe(true);
    expect(initial[sanusId], 'Sanus null origin note is plain text, unavailable and unconfirmed despite Van status').toBe(`Reserved for ${plainProject}. ${ending}`);
    expect(initial[knownId], 'Known origin note does not claim an unknown origin or location').toBe(`Reserved for ${plainProject}. Not available`);
    expect(Object.keys(await readNotes([randomUUID()]))).toEqual([]);
    expect(await snapshotInventory(), 'Notes requests are read-only across all inventory tables').toEqual(notesBefore);
  });

  it('a foreign reserved pull opens one review flag and one untouched outbox row, even under replays', async () => {
    expect((await deduct(sanusId, sanus.name)).result, 'Foreign Sanus pull opens a review').toBe('needs_review');
    [firstFlag] = (await db.select().from(flags).where(eq(flags.projectItemId, sanusId))) as [typeof firstFlag];
    expect(firstFlag && firstFlag.kind === 'reserved_conflict').toBe(true);
    const queued = await outboxRow(firstFlag.id);
    expect(queued?.status === 'queued' && queued.attempts === 0, 'New conflict creates one untouched outbox row').toBe(true);
    const replays = await Promise.all(Array.from({ length: 5 }, () => deduct(sanusId, sanus.name)));
    expect(replays.every((result) => result.reason === 'reserved_conflict_open' && result.flagId === firstFlag.id) &&
      (await db.select().from(alertOutbox)).length === 1 && (await db.select().from(flags).where(eq(flags.projectItemId, sanusId))).length === 1,
    'Five concurrent replays create no flag or outbox row').toBe(true);
    expect((await readNotes([sanusId]))[sanusId], 'Open stock conflict title is in the Sanus note without inferring mount from its name')
      .toBe(`Reserved for ${plainProject}. ${ending}. Open flag: Stock conflict`);
  });

  it('outbox sender (local 127.0.0.1 receiver only): configuration, claiming, retry, signature and backoff', async () => {
    const queued = await outboxRow(firstFlag.id);
    process.env.GAVIN_ALERT_WEBHOOK_SECRET = mockSecret;
    await deliverDueGavinAlerts();
    delete process.env.GAVIN_ALERT_WEBHOOK_SECRET;
    process.env.GAVIN_ALERT_WEBHOOK_URL = mockUrl;
    await deliverDueGavinAlerts();
    expect(await outboxRow(firstFlag.id)).toEqual(queued);
    expect(!posts.length && !(await deliveryAudits(firstFlag.id)).length, 'Missing URL or missing secret causes no send, outbox changes, or audit writes').toBe(true);

    process.env.GAVIN_ALERT_WEBHOOK_SECRET = mockSecret;
    failures.add(firstFlag.id);
    await Promise.all([deliverDueGavinAlerts(), deliverDueGavinAlerts()]);
    const retry = await outboxRow(firstFlag.id);
    expect(posts.length === 1 && retry.status === 'queued' && retry.attempts === 1 &&
      retry.lastError === 'Webhook HTTP 503' && retry.nextAttemptAt.getTime() > Date.now() + 45_000,
    'Concurrent workers claim once and failure schedules a one-minute retry').toBe(true);
    await deliverDueGavinAlerts();
    expect(posts.length, 'Retry sender does not resend before the scheduled time').toBe(1);
    failures.delete(firstFlag.id);
    await db.update(alertOutbox).set({ nextAttemptAt: new Date() }).where(eq(alertOutbox.flagId, firstFlag.id));
    await deliverDueGavinAlerts();
    const firstSent = await outboxRow(firstFlag.id);
    expect(firstSent.status === 'sent' && firstSent.attempts === 2 && firstSent.sentAt instanceof Date &&
      firstSent.lastError === null && (await deliveryAudits(firstFlag.id)).length === 2,
    'Retry succeeds and both delivery outcomes are recorded in audit_logs').toBe(true);

    await deduct(knownId, known.name);
    const [secondFlag] = await db.select().from(flags).where(eq(flags.projectItemId, knownId));
    const secondSent = await waitFor(() => outboxRow(secondFlag!.id), (row) => row?.status === 'sent');
    expect(secondSent.attempts === 1 && posts.length === 3 && posts.every((post) => post.committed), 'New flag automatically sends after the flag and audit commit').toBe(true);
    const expectedAlert = (title: string, item: string) => `${title}. Project: ${run} Requester. Item: ${item}. Reserved for ${plainProject}.`;
    expect(posts.every((post, i) => {
      const body = JSON.parse(post.raw.toString('utf8'));
      return post.method === 'POST' && post.contentType === 'application/json; charset=utf-8' &&
        post.signature === `sha256=${createHmac('sha256', mockSecret).update(post.raw).digest('hex')}` &&
        post.idempotency === body.flagId &&
        body.text === (i < 2 ? expectedAlert('Stock conflict', sanus.name) : expectedAlert('Needs mount / stock conflict', known.name)) &&
        Object.keys(body).sort().join(',') === 'flagId,text';
    }) && posts[0]!.raw.equals(posts[1]!.raw), 'Mock verifies X-Hub-Signature-256 over the exact flagId/text JSON, with identical bytes on retry').toBe(true);
    expect((await readNotes([knownId]))[knownId]!.endsWith('Open flag: Needs mount / stock conflict'), 'Exact mount tag selects the mount title in the notes').toBe(true);
    await db.update(flags).set({ resolvedAt: new Date() }).where(eq(flags.id, secondFlag!.id));
    expect((await readNotes([knownId]))[knownId], 'Resolved flags are omitted from notes').toBe(initial[knownId]);

    delete process.env.GAVIN_ALERT_WEBHOOK_URL;
    const failingLineId = randomUUID();
    await deduct(failingLineId, sanus.name);
    const [failingFlag] = await db.select().from(flags).where(eq(flags.projectItemId, failingLineId));
    failures.add(failingFlag!.id);
    process.env.GAVIN_ALERT_WEBHOOK_URL = mockUrl;
    for (let attempt = 1; attempt <= 6; attempt++) {
      // Advance the test row's scheduler without waiting for real wall-clock backoff.
      await db.update(alertOutbox).set({ nextAttemptAt: new Date() }).where(eq(alertOutbox.flagId, failingFlag!.id));
      await deliverDueGavinAlerts();
      const row = await outboxRow(failingFlag!.id);
      expect(row.attempts).toBe(attempt);
      if (attempt < 6) expect(row.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(59_000 * 2 ** (attempt - 1));
    }
    await deliverDueGavinAlerts();
    const failed = await outboxRow(failingFlag!.id);
    expect(failed.status === 'failed' && (await deliveryAudits(failingFlag!.id)).length === 6 &&
      posts.filter((post) => post.idempotency === failingFlag!.id).length === 6,
    'Repeated failures back off exponentially, stop after six attempts and audit every attempt').toBe(true);
  });

  it('test-alert endpoint: key checks, skips, loopback-only in development, signed TEST payload, writes nothing', async () => {
    const beforeTestAlert = await snapshotInventory();
    const priorPosts = posts.length;
    expect((await testAlert()).status === 401 && (await testAlert('invalid')).status === 401 && posts.length === priorPosts,
      'Test alert rejects missing or invalid Projects keys without sending').toBe(true);

    delete process.env.GAVIN_ALERT_WEBHOOK_URL;
    let testResponse = await testAlert(key);
    expect(testResponse.status === 200 && (await testResponse.json()).reason === 'webhook_not_configured' && posts.length === priorPosts,
      'Test alert skips without a URL').toBe(true);
    process.env.GAVIN_ALERT_WEBHOOK_URL = mockUrl;
    delete process.env.GAVIN_ALERT_WEBHOOK_SECRET;
    testResponse = await testAlert(key);
    expect(testResponse.status === 200 && (await testResponse.json()).reason === 'webhook_not_configured' && posts.length === priorPosts,
      'Test alert skips without a signing secret').toBe(true);
    process.env.GAVIN_ALERT_WEBHOOK_SECRET = mockSecret;

    // Intercept outbound fetch to prove a non-loopback target cannot be contacted (the test's own request to
    // the private 127.0.0.1 server uses the saved fetch, as the original's apiFetch did).
    process.env.GAVIN_ALERT_WEBHOOK_URL = 'https://gavin-test.invalid/webhook';
    let outboundAttempts = 0;
    const base = await internalBase();
    globalThis.fetch = async () => { outboundAttempts++; throw new Error('Unexpected outbound request'); };
    try {
      testResponse = await loopbackOnly(`${base}/api/integrations/projects/alerts/test`, { method: 'POST', headers: { 'x-api-key': key } });
      expect(testResponse.status === 200 && (await testResponse.json()).reason === 'local_mock_only' && outboundAttempts === 0,
        'Development blocks non-loopback test-alert URLs before making a request').toBe(true);
    } finally {
      globalThis.fetch = loopbackOnly;
      process.env.GAVIN_ALERT_WEBHOOK_URL = mockUrl;
    }

    const startTime = Date.now();
    testResponse = await testAlert(key);
    const sentTest = await testResponse.json();
    const post = posts[priorPosts];
    expect(post).toBeTruthy();
    const testBody = JSON.parse(post!.raw.toString('utf8'));
    const flagTime = Number(testBody.flagId.slice('TEST-'.length));
    expect(testResponse.status === 200 && sentTest.status === 'sent' && posts.length === priorPosts + 1 &&
      Object.keys(testBody).sort().join(',') === 'flagId,text' && /^TEST-\d+$/.test(testBody.flagId) &&
      flagTime >= startTime && flagTime <= Date.now() &&
      testBody.text.startsWith('TEST ALERT, not a real conflict: ') &&
      post!.method === 'POST' && post!.idempotency === testBody.flagId && sentTest.flagId === testBody.flagId &&
      post!.signature === `sha256=${createHmac('sha256', mockSecret).update(post!.raw).digest('hex')}`,
    'Local mock verifies exactly one correctly signed and clearly marked test alert').toBe(true);

    testReceiverStatus = 503;
    testResponse = await testAlert(key);
    expect(testResponse.status === 502 && (await testResponse.json()).status === 'failed' && posts.length === priorPosts + 2,
      'Test alert failure is reported without retrying or enqueueing').toBe(true);
    expect(await snapshotInventory(), 'Test alert success, failure and skip paths write no flags, outbox rows, audits or inventory data').toEqual(beforeTestAlert);
  });

  it('inventory_send_test_reserved_conflict_alert: write tool for technicians, one shared cooldown, writes nothing', async () => {
    const mcpTool = 'inventory_send_test_reserved_conflict_alert';
    const technician = (await botUser('technician', `${run} technician`)).token;
    const admin = (await botUser('admin', `${run} admin`)).token;
    const viewer = (await botUser('viewer', `${run} viewer`)).token;
    const callTestTool = (token?: string) => {
      const r = request(app).post(`/api/agent/tools/${mcpTool}`);
      return (token ? r.set('Authorization', `Bearer ${token}`) : r).send({});
    };
    const beforeMcp = await snapshotInventory();
    const beforeMcpPosts = posts.length;
    const listed = await request(app).post('/mcp').set('Authorization', `Bearer ${technician}`)
      .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(listed.status).toBe(200);
    const advertised = (listed.body.result.tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>).find((entry) => entry.name === mcpTool);
    expect(advertised?.annotations?.readOnlyHint === false && !(await toolNames(viewer)).includes(mcpTool),
      'The test alert is advertised as a write tool to technicians but not viewers').toBe(true);
    const denied = await callTestTool(viewer);
    expect((await callTestTool()).status === 401 && denied.status === 403 && posts.length === beforeMcpPosts,
      'The MCP test alert rejects unauthenticated and viewer calls without sending').toBe(true);
    testReceiverStatus = 204;
    const results = await Promise.all([technician, admin, technician].map(async (token) => {
      const response = await callTestTool(token);
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body.result as { httpStatus: number | null; result: string };
    }));
    expect(results.filter((result) => result.httpStatus === 204 && result.result === 'test alert sent').length === 1 &&
      results.filter((result) => result.httpStatus === null && result.result === 'cooldown active').length === 2 &&
      results.every((result) => Object.keys(result).sort().join(',') === 'httpStatus,result') &&
      posts.length === beforeMcpPosts + 1,
    'Concurrent authorized calls share one cooldown and return only the HTTP status and a short result').toBe(true);
    const mcpPost = posts[beforeMcpPosts]!;
    const mcpBody = JSON.parse(mcpPost.raw.toString('utf8'));
    expect(Object.keys(mcpBody).sort().join(',') === 'flagId,text' && /^TEST-\d+$/.test(mcpBody.flagId) &&
      mcpBody.text.startsWith('TEST ALERT, not a real conflict: ') && mcpPost.method === 'POST' &&
      mcpPost.signature === `sha256=${createHmac('sha256', mockSecret).update(mcpPost.raw).digest('hex')}`,
    'The local receiver verifies the MCP tool uses the same TEST payload and raw-body signature').toBe(true);
    expect(await snapshotInventory(), 'The MCP test alert and cooldown write nothing to inventory, flags, links, outbox, or audit logs').toEqual(beforeMcp);

    const [currentLink] = await db.select().from(links).where(eq(links.projectItemId, sanusId));
    expect(currentLink).toEqual(link);
    const currentItems = await db.select().from(items).where(inArray(items.id, [sanus.id, known.id, available.id]));
    for (const original of [sanus, known, available]) {
      expect(currentItems.find((row) => row.id === original.id), 'Notes, conflicts and alert delivery leave all fixture quantities, statuses and links unchanged').toEqual(original);
    }
  });
});
