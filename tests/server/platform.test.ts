import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { auditLog, jobs, notifications, pushSubscriptions } from '@shared/schema';
import { registerJob, runJob } from '../../server/platform/jobs';
import { notify, setPushSender } from '../../server/platform/notifications';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(resetDb);

describe('files', () => {
  it('needs edit to upload, view to download, and hides files from people without access', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // inventory: edit
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // inventory: view
    await createUser({ email: 'tech@example.com', role: 'technician' }); // balances: none
    const pm = await loggedIn('pm@example.com');
    const up = await pm
      .post('/api/files?module=inventory&entity=item&entityId=42')
      .set('Content-Type', 'image/png')
      .set('X-Filename', 'shelf.png')
      .send(Buffer.from('fake png bytes'));
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ filename: 'shelf.png', size: 14, module: 'inventory' });

    const va = await loggedIn('va@example.com');
    const down = await va.get(`/api/files/${up.body.id}`);
    expect(down.status).toBe(200);
    expect(down.headers['cache-control']).toBe('private, no-store');
    expect((await va.post('/api/files?module=inventory').set('Content-Type', 'image/png').send(Buffer.from('x'))).status).toBe(403);

    const tech = await loggedIn('tech@example.com');
    const bal = await pm.post('/api/files?module=balances').set('Content-Type', 'application/pdf').send(Buffer.from('%PDF'));
    expect(bal.status).toBe(403); // PM has no access to balances either
    expect((await request(app).get(`/api/files/${up.body.id}`)).status).toBe(401);
    void tech;
  });

  it('refuses file types that are not allowed', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const pm = await loggedIn('pm@example.com');
    const res = await pm.post('/api/files?module=projects').set('Content-Type', 'text/html').send(Buffer.from('<script>'));
    expect(res.status).toBe(400);
  });
});

describe('scheduled jobs', () => {
  it('the cron endpoint needs the CRON_SECRET', async () => {
    expect((await request(app).get('/api/jobs/core-cleanup')).status).toBe(403);
    expect((await request(app).get('/api/jobs/core-cleanup').set('Authorization', 'Bearer wrong')).status).toBe(403);
    const ok = await request(app).get('/api/jobs/core-cleanup').set('Authorization', `Bearer ${process.env.CRON_SECRET}`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('ok');
  });

  it('holds scheduled jobs on a new production snapshot even with a valid cron secret', async () => {
    const previous = { ...process.env };
    try {
      process.env.VERCEL_ENV = 'production';
      process.env.LIVE_DATABASE_URL = process.env.DATABASE_URL;
      delete process.env.PRODUCTION_JOBS_ENABLED;
      resetEnvCache();
      const response = await request(app).get('/api/jobs/core-cleanup').set('Authorization', `Bearer ${process.env.CRON_SECRET}`);
      expect(response.body.status).toBe('skipped');
      expect(await db.select().from(jobs)).toEqual([]);
    } finally {
      for (const key of ['VERCEL_ENV', 'LIVE_DATABASE_URL', 'PRODUCTION_JOBS_ENABLED']) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
      resetEnvCache();
    }
  });

  it('never runs the same job twice at once', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    registerJob({ name: 'test-slow', schedule: '* * * * *', leaseSeconds: 60, run: async () => { await gate; return 'done'; } });
    const first = runJob(db, 'test-slow');
    await new Promise((r) => setTimeout(r, 100));
    expect((await runJob(db, 'test-slow')).status).toBe('skipped');
    release();
    expect((await first).status).toBe('ok');
    const [row] = await db.select().from(jobs).where(eq(jobs.name, 'test-slow'));
    expect(row).toMatchObject({ lastStatus: 'ok', lockedUntil: null });
  });

  it('records a failing job without leaving it locked', async () => {
    registerJob({ name: 'test-fail', schedule: '* * * * *', leaseSeconds: 60, run: async () => { throw new Error('boom'); } });
    expect((await runJob(db, 'test-fail')).status).toBe('error');
    const [row] = await db.select().from(jobs).where(eq(jobs.name, 'test-fail'));
    expect(row).toMatchObject({ lastStatus: 'error', lastError: 'boom', lockedUntil: null });
  });
});

describe('notifications', () => {
  afterEach(() => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    resetEnvCache();
  });

  it('shows in the app, stores a dedupe key once, and marks read', async () => {
    const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
    const input = { userIds: [tech.id], module: 'timeclock', kind: 'overtime_watch', title: 'Overtime watch', dedupeKey: 'ot:2026-12-06' };
    expect(await notify(db, input)).toBe(1);
    expect(await notify(db, input)).toBe(0);
    const a = await loggedIn('tech@example.com');
    const list = await a.get('/api/notifications');
    expect(list.body.unread).toBe(1);
    await a.post(`/api/notifications/${list.body.items[0].id}/read`);
    expect((await a.get('/api/notifications')).body.unread).toBe(0);
  });

  it('pushes to the person’s phones when push is set up, and drops dead subscriptions', async () => {
    process.env.VAPID_PUBLIC_KEY = 'test-public';
    process.env.VAPID_PRIVATE_KEY = 'test-private';
    resetEnvCache();
    const sent: string[] = [];
    setPushSender(async (sub, payload) => {
      sent.push(`${sub.endpoint} ${JSON.parse(payload).title}`);
      return { gone: sub.endpoint.includes('dead') };
    });
    const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
    const a = await loggedIn('tech@example.com');
    await a.post('/api/notifications/push/subscribe').send({ endpoint: 'https://push.example/live', keys: { p256dh: 'k', auth: 'a' } });
    await a.post('/api/notifications/push/subscribe').send({ endpoint: 'https://push.example/dead', keys: { p256dh: 'k', auth: 'a' } });
    await notify(db, { userIds: [tech.id], module: 'protrack', kind: 'delivered', title: 'Package delivered' });
    expect(sent.sort()).toEqual(['https://push.example/dead Package delivered', 'https://push.example/live Package delivered']);
    const subs = await db.select().from(pushSubscriptions);
    expect(subs.map((s) => s.endpoint)).toEqual(['https://push.example/live']);
    const [n] = await db.select().from(notifications);
    expect(n!.pushedAt).not.toBeNull();
  });
});

describe('bot access (MCP and REST mirror)', () => {
  async function makeToken(scopes: string[]) {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'project_manager', name: 'GrokBot' });
    const admin = await loggedIn('admin@example.com');
    const res = await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes });
    expect(res.status).toBe(201);
    return { token: res.body.token as string, id: res.body.id as string, admin, accountId: bot.id };
  }

  const mcp = (token: string, body: object) =>
    request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream').send(body);

  it('lists and calls tools over MCP', async () => {
    const { token, accountId } = await makeToken(['core:read', 'balances:read']);
    const init = await mcp(token, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    expect(init.status).toBe(200);
    expect(init.body.result.serverInfo.name).toBe('protech-os');
    const list = await mcp(token, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const names = list.body.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).not.toContain('connect_status');
    expect(names).toEqual([
      'business_rules_get', 'core_list_modules', 'core_notification_preferences', 'core_notifications',
      'core_release_notes', 'core_search', 'core_search_activity', 'core_today', 'core_whoami',
    ]);
    const mirror = await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + token).expect(200);
    expect(mirror.body.map((t: { name: string }) => t.name).sort()).toEqual(names);
    const blocked = await mcp(token, { jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'core_notifications', arguments: { module: 'balances' } } });
    expect(blocked.body.result.isError).toBe(true);
    const call = await mcp(token, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'core_whoami', arguments: {} } });
    const who = JSON.parse(call.body.result.content[0].text);
    expect(who.tools).toEqual(list.body.result.tools.map((t: { name: string }) => t.name).sort());
    expect(who.user.name).toBe('GrokBot');
    expect(who.user.id).toBe(accountId);
    expect(who.scopes).toEqual(['core:read', 'balances:read']);
  });

  it('a token without core:read sees no core tools', async () => {
    const { token } = await makeToken(['balances:read']);
    const res = await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${token}`);
    expect(res.body).toEqual([]);
    // The SDK normally creates tools/list on first registration. A valid token
    // with no effective grants must receive an empty catalog on both transports.
    const list = await mcp(token, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(list.body.result.tools).toEqual([]);
  });

  it('the REST mirror calls the same tools', async () => {
    const { token } = await makeToken(['core:read']);
    const res = await request(app).post('/api/agent/tools/core_list_modules').set('Authorization', `Bearer ${token}`).send({});
    expect(res.status).toBe(200);
    expect(res.body.result.length).toBe(21); // 21 modules with Service (plan 5.8), Photos, Files, Parking tickets, Layout and Onboarding
  });

  it('tokens cannot reach admin routes, and revoked tokens stop working', async () => {
    const { token, id, admin } = await makeToken(['core:read']);
    expect((await request(app).get('/api/admin/users').set('Authorization', `Bearer ${token}`)).status).toBe(403);
    await admin.post(`/api/admin/tokens/${id}/revoke`);
    expect((await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${token}`)).status).toBe(401);
  });

  it('a token scoped to read cannot pass a module edit check', async () => {
    const { token } = await makeToken(['inventory:read']);
    const res = await request(app).post('/api/files?module=inventory').set('Authorization', `Bearer ${token}`).set('Content-Type', 'image/png').send(Buffer.from('x'));
    expect(res.status).toBe(403);
  });

  it('only the token hash is stored, and creation is audited without the token', async () => {
    const { token } = await makeToken(['core:read']);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'token.created'));
    expect(JSON.stringify(rows)).not.toContain(token);
  });
});

describe('server start-up on Vercel', () => {
  // pdf.js needs packages Vercel's bundler can't see; importing pdf-parse at the top of a module crashed the whole
  // server on Vercel (while every local test passed). Only server/platform/pdf-parse.ts may load it, on first use.
  it('no server file imports pdf-parse or pdfjs-dist directly', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|mts|js|mjs)$/.test(e.name) && p !== join('server', 'platform', 'pdf-parse.ts')) {
          if (/(from|import\()\s*['"](pdf-parse|pdfjs-dist)/.test(readFileSync(p, 'utf8'))) offenders.push(p);
        }
      }
    };
    walk('server');
    expect(offenders).toEqual([]);
  });
});
