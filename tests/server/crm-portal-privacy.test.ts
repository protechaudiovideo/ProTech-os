import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, customers, notifications, projects, pushSubscriptions, timelineEvents, users } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { notify, setPushSender } from '../../server/platform/notifications';
import { issueCustomerLink } from '../../server/crm/links';
import { notifyStep, timeline, updateDocument, upsertDocument } from '../../server/proposals/portal/documents';
import { app, createUser, db, loggedIn, resetDb, roleId } from './helpers';

beforeEach(resetDb);
afterEach(() => { vi.unstubAllEnvs(); resetEnvCache(); });

async function fixture() {
  const [customer] = await db.insert(customers).values({ displayName: 'Theater fixture' }).returning();
  const customerId = customer!.id;
  const [project] = await db.insert(projects).values({ customerId, name: 'Theater', priceCents: 1234567 }).returning();
  const jobId = project!.id;
  const doc = await upsertDocument(db, { customerId, jobId, kind: 'proposal', refId: randomUUID(), title: 'Theater proposal' });
  await db.insert(timelineEvents).values([
    { customerId, module: 'crm', kind: 'note', occurredAt: new Date('2026-01-01'), title: 'Use side door' },
    { customerId, module: 'proposals', kind: 'project', sourceRef: 'handoff:' + jobId, occurredAt: new Date('2026-01-02'), title: 'Equipment list ready' },
    { customerId, module: 'proposals', kind: 'document', sourceRef: 'client-portal:prior:accepted', occurredAt: new Date('2026-01-03'),
      title: 'Media room $460 added', body: 'Contract now $12,345.67' },
    { customerId, module: 'proposals', kind: 'document', sourceRef: 'client-portal:prior:paid', occurredAt: new Date('2026-01-04'),
      title: 'Paid change order fixture', body: '$460 by card' },
  ]);
  await timeline(db, doc, 'choices:11', 'Options changed $70', 'New total $12,345.67');
  await timeline(db, doc, 'accepted', 'Theater $12,345.67 accepted', 'Contract $12,345.67');
  await timeline(db, doc, 'paid', 'Paid deposit fixture', '$1,234.56 by bank transfer (ACH)');
  return { customerId, jobId, doc, path: '/api/crm/customers/' + customerId };
}

async function token(userId: string, scopes: string[]) {
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Private fixture', tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12), userId, scopes });
  const auth = 'Bearer ' + secret;
  return {
    get: (path: string) => request(app).get(path).set('Authorization', auth),
    post: (path: string) => request(app).post(path).set('Authorization', auth),
    agent: async (name: string, input: object) =>
      (await request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(input).expect(200)).body.result,
    mcp: async (name: string, input: object) => {
      const { body } = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
        .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } }).expect(200);
      expect(body.result.isError).toBeFalsy();
      return JSON.parse(body.result.content[0].text);
    },
  };
}

function checkHistory(payload: unknown, prices: boolean, payments: boolean) {
  const text = JSON.stringify(payload);
  expect(text).toContain('Use side door');
  expect(text).toContain('Equipment list ready');
  expect(text.includes('Paid deposit fixture')).toBe(payments);
  expect(text.includes('Paid change order fixture')).toBe(payments);
  expect(text.includes('$12,345.67')).toBe(prices);
  if (!payments) expect(text).not.toMatch(/ACH|by card|:paid|1,234\.56/);
  if (!prices) {
    expect(text).toContain('Proposal accepted');
    expect(text).toContain('Change order accepted');
    expect(text).not.toContain('$');
  }
}

it('keeps the technician job context, distinguishes contract prices from receipts, and applies current permissions to old rows', async () => {
  const { path } = await fixture();
  for (const [role, prices, payments] of [['technician', false, false], ['project_manager', true, false], ['admin', true, true]] as const) {
    const user = await createUser({ role, email: role + '@example.test' });
    const person = await loggedIn(user.email);
    checkHistory((await person.get(path + '/timeline').expect(200)).body, prices, payments);
    const jobs = await person.get(path + '/jobs').expect(200);
    expect(jobs.body).toMatchObject({ seesMoney: prices, seesFinances: payments });
    expect(jobs.text.includes('1234567')).toBe(prices);
  }
});

it('intersects credentials with roles for raw CRM, MCP and the authenticated tool mirror', async () => {
  const { path, customerId, jobId } = await fixture();
  for (const [role, extra, prices, payments] of [
    ['admin', [], false, false],
    ['admin', ['proposals:read'], true, false],
    ['admin', ['balances:read'], true, true],
    ['technician', ['balances:read', 'proposals:read'], false, false],
    ['project_manager', ['balances:read'], false, false],
  ] as const) {
    const user = await createUser({ role, email: randomUUID() + '@example.test' });
    const api = await token(user.id, ['crm:read', ...extra]);
    checkHistory((await api.get(path + '/timeline').expect(200)).body, prices, payments);
    for (const url of [path, path + '/jobs', '/api/crm/projects', '/api/crm/projects/' + jobId]) {
      const response = await api.get(url).expect(200);
      expect(response.text.includes('1234567'), url).toBe(prices);
      expect(response.text.includes('"invoices"'), url).toBe(payments && url.endsWith('/jobs'));
    }
    for (const tool of ['crm_timeline', 'crm_get_customer']) {
      for (const invoke of [api.agent, api.mcp]) checkHistory(await invoke(tool, { customerId }), prices, payments);
    }
  }
});

it('removes hidden payments before pagination, kinds and last activity, even when they fill the page', async () => {
  const { path, customerId } = await fixture();
  await db.insert(timelineEvents).values(Array.from({ length: 55 }, (_, index) => ({
    customerId, module: 'proposals', kind: 'document', sourceRef: 'client-portal:history-' + index + ':paid',
    occurredAt: new Date('2099-01-01'), title: 'Receipt ' + index,
  })));
  const user = await createUser({ role: 'technician', email: 'tech@example.test' });
  const tech = await loggedIn(user.email);
  const history = (await tech.get(path + '/timeline?kind=document').expect(200)).body;
  expect(history.hasMore).toBe(false);
  expect(history.items).toHaveLength(1);
  expect(history.items[0]).toMatchObject({ title: 'Change order accepted', body: null });
  expect((await tech.get('/api/crm/customers').expect(200)).body.items[0].lastActivityAt).not.toContain('2099');
  const api = await token(user.id, ['crm:read']);
  for (const invoke of [api.mcp, api.agent]) {
    checkHistory(await invoke('crm_get_customer', { customerId }), false, false);
    checkHistory(await invoke('crm_timeline', { customerId }), false, false);
  }
});

it('keeps the legacy customer link limited to safe proposal status and signatures', async () => {
  const { customerId } = await fixture();
  const actor = await createUser({ role: 'admin', email: 'owner@example.test' });
  const link = await issueCustomerLink(db, customerId, actor.id);
  const response = await request(app).get('/api/public/customer-link/' + link).expect(200);
  expect(response.body.proposals).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Proposal accepted' })]));
  expect(JSON.stringify(response.body.proposals)).not.toMatch(/Paid deposit|ACH|\$/);
});

it('checks the sender before storing or pushing receipts and scope totals, then rechecks on role changes', async () => {
  const { doc } = await fixture();
  const owner = await createUser({ role: 'admin', email: 'owner@example.test' });
  const sender = await createUser({ role: 'project_manager', email: 'sender@example.test' });
  const pm = await loggedIn(sender.email);
  const proposal = await updateDocument(db, doc.id, { sentById: sender.id });
  const pushes: Record<string, { title: string; body: string; badge: number }[]> = { owner: [], sender: [] };
  vi.stubEnv('VAPID_PUBLIC_KEY', 'sample-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'sample-private');
  resetEnvCache();
  setPushSender(async (sub, body) => {
    pushes[new URL(sub.endpoint).pathname.slice(1)]!.push(JSON.parse(body));
    return {};
  });
  await db.insert(pushSubscriptions).values([owner, sender].map(u => ({
    userId: u.id, endpoint: 'https://push.example/' + u.name, p256dh: 'fixture', auth: 'fixture',
  })));
  await notifyStep(db, proposal, 'signed', 'Contract $12,345.67');
  await notifyStep(db, proposal, 'paid', '$1,234.56 by bank transfer (ACH)');
  await notifyStep(db, proposal, 'paid', '$1,234.56 by bank transfer (ACH)');
  expect(pushes.owner).toHaveLength(2);
  expect(pushes.owner![1]!.body).toContain('ACH');
  expect(pushes.sender).toHaveLength(1);
  expect(pushes.sender![0]!.body).toContain('Contract');
  expect((await db.select().from(notifications).where(eq(notifications.userId, sender.id))).map(n => n.kind)).toEqual(['client_signed']);
  expect((await pm.get('/api/notifications').expect(200)).body.unread).toBe(1);
  await db.update(users).set({ roleId: await roleId('technician') }).where(eq(users.id, sender.id));
  await notifyStep(db, proposal, 'accepted', 'Contract $12,345.67');
  await notify(db, { userIds: [sender.id], module: 'crm', kind: 'job_note', title: 'Rack location updated' });
  expect(pushes.sender).toHaveLength(2);
  expect(pushes.sender![1]).toMatchObject({ title: 'Rack location updated', badge: 1 });
  const feed = await pm.get('/api/notifications').expect(200);
  expect(feed.body.unread).toBe(1);
  expect(feed.body.items).toHaveLength(1);
  expect(feed.text).toContain('Rack location updated');
  expect(feed.text).not.toMatch(/Contract|ACH|client_signed|client_accepted/);
});

it('excludes old alerts from unread counts, read receipts, device enrollment and scoped metadata on both tool transports', async () => {
  const person = await createUser({ role: 'project_manager', email: 'alerts@example.test' });
  const pm = await loggedIn(person.email);
  const [paid] = await db.insert(notifications).values([
    { userId: person.id, module: 'proposals', kind: 'client_paid', title: 'ACH deposit', body: 'Private receipt' },
    { userId: person.id, module: 'proposals', kind: 'client_signed', title: 'Scope signed', body: 'Contract $12,345.67' },
    { userId: person.id, module: 'crm', kind: 'job_note', title: 'Rack location updated' },
    ...Array.from({ length: 51 }, () => ({
      userId: person.id, module: 'crm', kind: 'payment_received', title: 'Private receipt', createdAt: new Date('2099-01-01'),
    })),
  ]).returning();
  const feed = await pm.get('/api/notifications').expect(200);
  expect(feed.body.unread).toBe(2);
  expect(feed.body.items).toHaveLength(2);
  expect(feed.text).not.toMatch(/ACH|receipt|payment_received|client_paid/);
  await pm.post('/api/notifications/' + paid!.id + '/read').expect(200);
  await pm.post('/api/notifications/read-all').expect(200);
  expect((await pm.get('/api/notifications').expect(200)).body.unread).toBe(0);
  expect((await db.select().from(notifications)).filter(n => n.readAt)).toHaveLength(2);
  const crm = await token(person.id, ['crm:read']);
  await crm.get('/api/notifications').expect(403);
  await crm.post('/api/agent/tools/core_notifications').send({ module: 'crm' }).expect(403);
  await crm.post('/api/notifications/push/subscribe').send({ endpoint: 'https://example.test', keys: { p256dh: 'x', auth: 'y' } }).expect(403);
  expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  await db.update(users).set({ roleId: await roleId('admin') }).where(eq(users.id, person.id));
  expect((await pm.get('/api/notifications').expect(200)).body.unread).toBe(52);
  for (const finance of [false, true]) {
    const api = await token(person.id, ['core:read', 'proposals:read', 'crm:read', ...(finance ? ['balances:read'] : [])]);
    await api.get('/api/notifications').expect(403);
    await api.post('/api/notifications/read-all').expect(403);
    for (const invoke of [api.mcp, api.agent]) {
      const proposals = await invoke('core_notifications', { module: 'proposals' });
      expect(proposals.map((n: { kind: string }) => n.kind)).toContain('client_signed');
      expect(JSON.stringify(proposals).includes('client_paid')).toBe(finance);
      expect(JSON.stringify(proposals)).not.toMatch(/ACH|Contract|Private receipt|Scope signed/);
      const lookup = await invoke('core_notifications', { module: 'proposals', id: paid!.id });
      expect(lookup).toHaveLength(finance ? 1 : 0);
      const notices = await invoke('core_notifications', { module: 'crm', unreadOnly: true });
      expect(notices).toHaveLength(finance ? 25 : 0);
    }
  }
});

it('exposes only the selected call transcript to CRM readers across both tool transports', async () => {
  const { customerId } = await fixture();
  const [call] = await db.insert(timelineEvents).values({ customerId, kind: 'call', module: 'import:justcall',
    title: 'Voicemail', sourceRef: 'justcall:call:CA123', occurredAt: new Date(),
    body: 'From JustCall\nRecording: https://recordings.justcall.io/legacy.mp3\nVoicemail transcript: Hi.\nPlease call back.\nJustCall AI summary:\nSummary' }).returning();
  const user = await createUser({ role: 'admin', email: 'calls@example.test' });
  const reader = await token(user.id, ['crm:read']);
  const denied = await token(user.id, ['core:read']);
  const input = { customerId, eventId: call!.id };
  for (const invoke of [reader.agent, reader.mcp])
    expect(await invoke('crm_call_detail', input)).toEqual({ transcript: 'Hi.\nPlease call back.', hasRecording: true });
  await denied.get('/api/crm/customers/' + customerId + '/calls/' + call!.id).expect(403);
  await denied.post('/api/agent/tools/crm_call_detail').send(input).expect(403);
});
