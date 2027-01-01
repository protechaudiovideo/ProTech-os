// ProTrack (the Replit "ProTrack" package tracker) inside ProTech OS: sign-in and roles, packages and their
// lifecycle, the audit fixes Ben picked (A-TRK-01…09, 12, 13, 15, 17, 18, 19, 21, 23), private photos, labels,
// notifications instead of Slack (D-16), the Gmail connection through ProTech's Google client (read-only, tokens
// sealed), the one email-scan service and its lock, the email-check job, the tools on the one MCP endpoint and the
// Projects ↔ ProTrack link. No test reaches an outside host: Google is a fake (setGoogleFetch) and global fetch only
// lets 127.0.0.1 through (carrier lookups are stubbed per test).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { auditLog, notifications, userPermissionOverrides, users as coreUsers } from '@shared/schema';
import * as PT from '@shared/schema/protrack';
import * as PJ from '@shared/schema/projects';
import { resetProtrackApp, internalBase, projectsTracker } from '../../server/protrack';
import { storage } from '../../server/protrack/storage';
import { setGoogleFetch, sealToken, storedGmailTokens, GMAIL_SCOPES, googleCall } from '../../server/protrack/gmail';
import { amazonReportPackages } from '../../server/protrack/amazon-reconciliation';
import { reconcileScanResults, acquireScanLock, releaseScanLock, runDueScans, requestScan, isScanOverdue } from '../../server/protrack/scan';
import { resetCarrierTokens } from '../../server/protrack/tracking';
import { resetProjectsApp } from '../../server/projects';
import { syncProjectPackages } from '../../server/projects/package-sync';
import { listJobs, runJob } from '../../server/platform/jobs';
import { resetEnvCache } from '../../server/env';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

type Agent = Awaited<ReturnType<typeof loggedIn>>;
const T = (p: string) => `/api/protrack${p}`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

// ---- Outside hosts: none. Carrier lookups answer from `carrier` when a test sets it. ----------------------------
const realFetch = globalThis.fetch;
let carrier: ((url: string, init?: RequestInit) => Response | undefined) | undefined;
const outbound: string[] = [];
beforeEach(async () => {
  await resetDb();
  resetProtrackApp();
  resetProjectsApp();
  resetCarrierTokens();
  carrier = undefined;
  outbound.length = 0;
  for (const k of ['UPS_CLIENT_ID', 'UPS_CLIENT_SECRET', 'FEDEX_CLIENT_ID', 'FEDEX_CLIENT_SECRET', 'USPS_CLIENT_ID', 'USPS_CLIENT_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DATA_ENCRYPTION_KEY', 'OUTBOUND_ENABLED', 'APP_URL']) delete process.env[k];
  resetEnvCache();
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (/^http:\/\/127\.0\.0\.1[:/]/.test(url)) return realFetch(input as never, init);
    outbound.push(url);
    const answer = carrier?.(url, init);
    if (answer) return answer;
    throw new Error(`Unexpected outside request in a test: ${url}`);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  setGoogleFetch(null);
});

async function people() {
  await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ada Admin' });
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat Manager' });
  await createUser({ email: 'tech@example.com', role: 'technician', name: 'Terry Tech' });
  await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val Assistant' });
  return {
    admin: await loggedIn('admin@example.com'),
    pm: await loggedIn('pm@example.com'),
    tech: await loggedIn('tech@example.com'),
    va: await loggedIn('va@example.com'),
  };
}

async function newPackage(a: Agent, body: Record<string, unknown> = {}) {
  const res = await a.post(T('/packages')).send({ trackingNumber: `1Z${Math.random().toString().slice(2, 18).padEnd(16, '0')}`, carrier: 'ups', name: 'Sonos Amp', poNumber: 'Smith', ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as PT.Package;
}

async function photoFor(a: Agent, packageId?: string) {
  const url = await a.post(T('/uploads/request-url')).send({ name: 'box.png', size: PNG.length, contentType: 'image/png' });
  expect(url.status).toBe(200);
  const put = await a.put(url.body.uploadURL).set('Content-Type', 'image/png').send(PNG);
  expect(put.status, JSON.stringify(put.body)).toBe(200);
  if (packageId) expect((await a.post(T(`/packages/${packageId}/photos`)).send({ photoUrl: url.body.objectPath })).status).toBe(200);
  return url.body.objectPath as string;
}

async function auditRows(action?: string) {
  const rows = await db.select().from(PT.auditLogs);
  return action ? rows.filter((r) => r.action === action) : rows;
}

async function notesFor(email: string) {
  const [u] = await db.select().from(coreUsers).where(eq(coreUsers.email, email));
  return db.select().from(notifications).where(and(eq(notifications.userId, u!.id), eq(notifications.module, 'protrack')));
}

// ---- Fake Google ------------------------------------------------------------------------------------------------
type Mail = { id: string; from: string; subject: string; date?: string; body: string; auth?:string; labels?:string[] };
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
function fakeGoogle(mail: Mail[] = [], opts: { tokenStatus?: number; pageSize?: number } = {}) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  setGoogleFetch(async (url, init) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body });
    const u = new URL(url);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u.host === 'oauth2.googleapis.com' && u.pathname === '/token') {
      if (opts.tokenStatus) return json({ error: 'invalid_grant' }, opts.tokenStatus);
      const params = new URLSearchParams(init.body ?? '');
      return json({ access_token: params.get('grant_type') === 'refresh_token' ? 'refreshed-access' : 'new-access', refresh_token: params.get('grant_type') === 'authorization_code' ? 'new-refresh' : undefined, expires_in: 3600 });
    }
    if (u.pathname === '/oauth2/v2/userinfo') return json({ email: 'orders@protech.example' });
    if (u.pathname === '/gmail/v1/users/me/messages') {
      const q = u.searchParams.get('q') ?? '';
      // The broad query returns everything; the vendor searches return their own senders.
      const hits = mail.filter((m) => q.includes('subject:shipped') || (q.includes('amazon.com') && m.from.includes('amazon.com')) || (q.includes('bhphoto') && /bhphoto/.test(m.from)) || (q.includes('originacoustics') && m.from.includes('originacoustics')));
      const start=Number(u.searchParams.get('pageToken') ?? 0);
      const end=start+(opts.pageSize ?? 500);
      return json({ messages: hits.slice(start,end).map((m) => ({ id: m.id })), nextPageToken: end<hits.length ? String(end) : undefined });
    }
    const one = u.pathname.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/);
    if (one) {
      const m = mail.find((x) => x.id === decodeURIComponent(one[1]!));
      if (!m) return json({ error: 'not found' }, 404);
      return json({ id: m.id, labelIds:m.labels, payload: { mimeType: 'text/plain', headers: [{name:'Authentication-Results',value:m.auth ?? (m.from.includes('@amazon.com') ? 'mx.google.com; dmarc=pass header.from=amazon.com' : '')},{ name: 'Subject', value: m.subject }, { name: 'From', value: m.from }, { name: 'Date', value: m.date ?? new Date().toUTCString() }], body: { data: b64(m.body) } } });
    }
    return json({ error: 'unexpected' }, 500);
  });
  return calls;
}

function googleOn() {
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');
  process.env.APP_URL = 'https://os.example.com';
  resetEnvCache();
}

/** The ProTrack row for a ProTech OS person (made on their first request). */
async function ptUser(email: string) {
  const [row] = await db.select().from(PT.users).where(eq(PT.users.email, email));
  return row!;
}

async function connectGmail(a: Agent, email = 'admin@example.com') {
  googleOn();
  fakeGoogle();
  const start = await a.get(T('/gmail/auth'));
  expect(start.status).toBe(200);
  const state = new URL(start.body.authUrl).searchParams.get('state')!;
  const back = await a.get(T(`/gmail/callback?code=abc&state=${state}`));
  expect(back.status).toBe(302);
  expect(back.headers.location).toBe('/protrack?gmail_connected=true');
  return ptUser(email);
}

const amazonLink = (order: string, shipment = 'sampleShipment') =>
  '\nhttps://business.amazon.com/abredir/progress-tracker/package?orderId=' + order + '&shipmentId=' + shipment;
const amazonConfirm = (order: string, item = 'Sonos Era 100 Speaker'): Mail => ({
  id: `amz-${order}`, from: 'Amazon.com <auto-confirm@amazon.com>', subject: `Your Amazon.com order of "${item}"`,
  body: `Order #${order}\nYour estimated delivery date is: December 22\nThanks for shopping with us.`,
});

// =================================================================================================================
describe('Sign-in, roles and the app’s replaced pieces (D-07, TRK-001…008)', () => {
  it('maps ProTech OS levels: manage → admin, edit → technician, view → reads only, none → refused', async () => {
    const { admin, pm, tech, va } = await people();
    expect((await request(app).get(T('/packages'))).status).toBe(401);
    expect((await admin.get(T('/auth/user'))).body.role).toBe('admin');
    expect((await pm.get(T('/auth/user'))).body.role).toBe('technician');
    expect((await tech.get(T('/auth/user'))).body.role).toBe('technician');
    expect((await va.get(T('/auth/user'))).body.role).toBe('technician');
    // View reads only (the Virtual Assistant role).
    expect((await va.get(T('/packages/active'))).status).toBe(200);
    expect((await va.post(T('/packages')).send({ trackingNumber: '1Z0000000000000001', carrier: 'ups' })).status).toBe(403);
    // Admin powers need manage (TRK-005).
    for (const [method, path] of [['patch', '/settings'], ['patch', '/email/settings'], ['get', '/admin/audit-logs'], ['get', '/gmail/auth'], ['post', '/gmail/disconnect']] as const) {
      expect((await tech[method](T(path)).send({})).status, path).toBe(403);
    }
    // No level at all.
    const roles = (await admin.get('/api/admin/roles')).body as Array<{ id: string; key: string }>;
    const techRole = roles.find((r) => r.key === 'technician')!;
    await admin.put(`/api/admin/roles/${techRole.id}/permissions`).send({ protrack: 'none' });
    expect((await tech.get(T('/packages'))).status).toBe(403);
  });

  it('links a row copied from the Replit app by email; the current user carries no tokens (TRK-006, A-TRK-14)', async () => {
    await db.insert(PT.users).values({ email: 'Tech@Example.com', firstName: 'Terry', lastName: 'T', gmailAccessToken: 'x', gmailRefreshToken: 'y' });
    const { tech } = await people();
    const reload = vi.spyOn(storage, 'getUser');
    try {
      const me = await tech.get(T('/auth/user'));
      expect(me.body).toMatchObject({ email: 'Tech@Example.com', firstName: 'Terry' });
      for (const k of ['gmailAccessToken', 'gmailRefreshToken', 'gmailTokenExpiry', 'passwordHash', 'coreUserId']) expect(me.body[k]).toBeUndefined();
      const settings = await tech.get(T('/email/settings'));
      expect(settings.body).toEqual({ emailScanEnabled: false, emailScanInterval: 'manual', lastEmailScan: null });
      expect(reload).not.toHaveBeenCalled();
    } finally {
      reload.mockRestore();
    }
    expect((await db.select().from(PT.users)).filter((u) => u.email?.toLowerCase() === 'tech@example.com')).toHaveLength(1);
  });

  it('the app’s login, sign-up, logout, seeded admin, user admin, keep-alive, push and Amazon cookie routes are gone (A-TRK-01/02/12/15)', async () => {
    const { admin } = await people();
    for (const [method, path] of [
      ['post', '/login'], ['post', '/register'], ['get', '/logout'], ['get', '/admin/users'], ['patch', '/admin/users/x/role'], ['delete', '/admin/users/x'],
      ['get', '/cron/keepalive'], ['post', '/push/subscribe'], ['get', '/push/vapid-public-key'], ['get', '/amazon/status'], ['post', '/amazon/sync'],
      ['post', '/packages/bulk-archive'], ['get', '/admin/mcp/tokens'],
    ] as const) {
      expect((await admin[method](T(path)).send({})).status, path).toBe(404);
    }
    // UniFi stays retired (TRK-066).
    expect((await admin.get(T('/unifi/status'))).status).toBe(410);
    // The Projects lookup is not reachable from outside (only the private loopback).
    expect((await admin.get(T('/external/packages'))).status).toBe(403);
  });

  it('TRK-007: a processor’s name by id', async () => {
    const { tech } = await people();
    const me = (await tech.get(T('/auth/user'))).body;
    expect((await tech.get(T(`/users/${me.id}`))).body).toEqual({ id: me.id, firstName: 'Terry', lastName: 'Tech', email: 'tech@example.com' });
  });

  it('A-TRK-04: a user who owns packages cannot be deleted (no cascade to shared records)', async () => {
    const { tech } = await people();
    await newPackage(tech);
    const owner = await ptUser('tech@example.com');
    await expect(db.delete(PT.users).where(eq(PT.users.id, owner.id))).rejects.toThrow();
    expect(await db.select().from(PT.packages)).toHaveLength(1);
  });
});

// =================================================================================================================
describe('Packages and the dashboard (TRK-009…032)', () => {
  it('TRK-023: add by hand: duplicates refused, first event, notification and audit; one row per number (A-TRK-07)', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech, { trackingNumber: '1ZAAA0000000000001' });
    expect(pkg).toMatchObject({ status: 'pending', fromEmail: false, poNumber: 'Smith' });
    expect((await tech.post(T('/packages')).send({ trackingNumber: '1ZAAA0000000000001', carrier: 'ups' })).body.message).toBe('Package with this tracking number already exists');
    expect((await tech.get(T(`/packages/${pkg.id}/events`))).body.map((e: PT.TrackingEvent) => e.description)).toEqual(['Package tracking started']);
    expect((await notesFor('admin@example.com')).map((n) => n.title)).toEqual(['📦 New Package Added - Sonos Amp']);
    expect((await notesFor('admin@example.com'))[0]!.body).toContain('Source: Manual Entry');
    expect((await auditRows('create'))[0]!.details).toBe('Created package: 1ZAAA0000000000001 (ups)');
    // Invalid bodies are refused.
    expect((await tech.post(T('/packages')).send({ trackingNumber: '', carrier: 'ups' })).status).toBe(400);
    expect((await tech.post(T('/packages')).send({ trackingNumber: 'X1', carrier: 'boat' })).status).toBe(400);
    // The database itself keeps one package per number.
    await expect(db.insert(PT.packages).values({ userId: pkg.userId, trackingNumber: '1ZAAA0000000000001', carrier: 'ups' })).rejects.toThrow();
  });

  it('TRK-009/010/011: active list with labels, counts, processed pages (limit ≤ 20, bad carrier → 400)', async () => {
    const { tech } = await people();
    const a = await newPackage(tech);
    const b = await newPackage(tech);
    await newPackage(tech);
    await db.update(PT.packages).set({ status: 'processed' }).where(eq(PT.packages.id, a.id));
    await db.update(PT.packages).set({ status: 'canceled' }).where(eq(PT.packages.id, b.id));
    expect((await tech.get(T('/packages/counts'))).body).toEqual({ deployed: 1, processed: 1, canceled: 1 });
    expect((await tech.get(T('/packages/active'))).body).toHaveLength(2);
    const page = (await tech.get(T('/packages/processed?page=1&limit=50'))).status;
    expect(page).toBe(400);
    const ok = (await tech.get(T('/packages/processed?page=1&limit=20&search=Smith'))).body;
    expect(ok).toMatchObject({ total: 1, page: 1, pageSize: 20, totalPages: 1 });
    expect(ok.packages[0].labels).toEqual([]);
    expect((await tech.get(T('/packages/processed?carrier=boat'))).status).toBe(400);
  });

  it('TRK-020: Amazon order links redirect in the browser; bad ids are refused', async () => {
    const { tech } = await people();
    const ok = await tech.get(T('/amazon-orders/123-1234567-1234567/open'));
    expect(ok.status).toBe(302);
    expect(ok.headers.location).toBe('https://www.amazon.com/gp/your-account/order-details?orderID=123-1234567-1234567&nodl=1');
    expect((await tech.get(T('/amazon-orders/abc/open'))).status).toBe(400);
  });

  it('TRK-025…030: edits are allowlisted (A-TRK-05) and audited per field', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech, { trackingNumber: '1ZBBB0000000000001' });
    const other = await newPackage(tech);
    // Owner, status, photos and dates the server sets are ignored (A-TRK-05).
    const sneaky = await tech.patch(T(`/packages/${pkg.id}`)).send({ userId: other.userId, status: 'processed', photos: ['https://evil.example/x.png'], processedBy: 'x', name: 'Amp' });
    expect(sneaky.status).toBe(200);
    expect(sneaky.body).toMatchObject({ status: 'pending', photos: [], name: 'Amp', nameManuallyEdited: true });
    expect((await auditRows('rename'))[0]!.details).toBe('Amp|1ZBBB0000000000001|Renamed from "Sonos Amp" to "Amp"');
    await tech.patch(T(`/packages/${pkg.id}`)).send({ trackingNumber: '1ZBBB0000000000002' });
    expect((await auditRows('edit_tracking'))[0]!.details).toBe('Amp|1ZBBB0000000000002|Tracking number changed from 1ZBBB0000000000001 to 1ZBBB0000000000002');
    expect((await tech.patch(T(`/packages/${pkg.id}`)).send({ trackingNumber: other.trackingNumber })).status).toBe(400);
    await tech.patch(T(`/packages/${pkg.id}`)).send({ poNumber: 'Jones' });
    expect((await auditRows('update')).map((r) => r.details)).toContain('Amp|1ZBBB0000000000002|P.O. number changed from "Smith" to "Jones"');
    await tech.patch(T(`/packages/${pkg.id}`)).send({ deliveryLocation: 'Staples', description: 'Leave at desk', estimatedDelivery: '2026-12-20T12:00:00.000Z' });
    const now = (await tech.get(T(`/packages/${pkg.id}`))).body;
    expect(now).toMatchObject({ deliveryLocation: 'Staples', description: 'Leave at desk', estimatedDelivery: '2026-12-20T12:00:00.000Z' });
    expect((await tech.patch(T(`/packages/${pkg.id}`)).send({ isArchived: 'yes' })).status).toBe(400);
  });

  it('TRK-031: delete one and many, audited', async () => {
    const { tech } = await people();
    const a = await newPackage(tech);
    const b = await newPackage(tech);
    const c = await newPackage(tech, { name: 'Audio cable, black' });
    expect((await tech.delete(T(`/packages/${a.id}`))).status).toBe(204);
    expect((await tech.post(T('/packages/bulk-delete')).send({ packageIds: [b.id, c.id, 'missing'] })).body).toEqual({ deleted: 2 });
    expect((await tech.post(T('/packages/bulk-delete')).send({ packageIds: [] })).status).toBe(400);
    expect((await auditRows('bulk_delete'))[0]!.details).toBe(`Sonos Amp|${b.trackingNumber}\nAudio cable, black|${c.trackingNumber}`);
    for (const pkg of [a, b, c]) {
      const retry = await tech.post(T('/packages')).send({ trackingNumber: pkg.trackingNumber.toLowerCase(), carrier: 'ups' });
      expect(retry.status).toBe(409);
    }
    expect(await db.select().from(PT.packages)).toHaveLength(0);
  });
});

// =================================================================================================================
describe('Lifecycle: status, process, pick up, cancel, restore (TRK-033…042, A-TRK-08/09)', () => {
  it('processing needs a location and, while the setting is on, a photo (one check for app and bots, A-TRK-08)', async () => {
    const { admin, tech } = await people();
    const pkg = await newPackage(tech);
    const noLoc = await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'processed', processedLocation: '__custom' });
    expect(noLoc.body.code).toBe('LOCATION_REQUIRED');
    const noPhoto = await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'processed', processedLocation: 'locker' });
    expect(noPhoto.status).toBe(400);
    expect(noPhoto.body.code).toBe('PHOTOS_REQUIRED');
    // Switched off by an admin, processing works without a photo.
    await admin.patch(T('/settings')).send({ photoRequiredForProcessing: false });
    const done = await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'processed', processedLocation: 'locker' });
    expect(done.body).toMatchObject({ status: 'processed', processedLocation: 'locker' });
    const me = (await tech.get(T('/auth/user'))).body;
    expect(done.body.processedBy).toBe(me.id);
    const events = (await tech.get(T(`/packages/${pkg.id}/events`))).body.map((e: PT.TrackingEvent) => e.description);
    expect(events).toContain('Processed - stored in NextFab');
    await photoFor(tech, pkg.id);
    expect((await admin.get(T('/admin/audit-logs?action=process'))).body).toMatchObject([{
      details: 'Sonos Amp|' + pkg.trackingNumber + '|Stored in NextFab', userId: me.id, photoCount: 0, source: 'app',
    }]);
    expect((await notesFor('tech@example.com')).map((n) => n.title)).toContain('Package Processed');
    // TRK-036: move it.
    await tech.patch(T(`/packages/${pkg.id}`)).send({ processedLocation: 'van' });
    expect((await tech.get(T(`/packages/${pkg.id}/events`))).body.map((e: PT.TrackingEvent) => e.description)).toContain('Storage location changed to Van');
  });

  it('TRK-035: bulk process skips packages without a photo while the rule is on', async () => {
    const { tech } = await people();
    const a = await newPackage(tech);
    const b = await newPackage(tech);
    await photoFor(tech, a.id);
    const res = await tech.post(T('/packages/bulk-process')).send({ packageIds: [a.id, b.id], processedLocation: "Ben's House" });
    expect(res.body).toMatchObject({ processed: 1, skippedForPhotos: 1, skippedPackages: ['Sonos Amp'] });
    expect((await auditRows('bulk_process'))[0]!.details).toBe(`Sonos Amp|${a.trackingNumber}|Ben's House · 1 photo`);
    expect((await tech.post(T('/packages/bulk-process')).send({ packageIds: [a.id], processedLocation: '' })).body.code).toBe('LOCATION_REQUIRED');
  });

  it('TRK-037/038: pick up needs a photo; the pickup notification counts the photos', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const refused = await tech.patch(T(`/packages/${pkg.id}`)).send({ isArchived: true });
    expect(refused.body).toMatchObject({ code: 'PHOTOS_REQUIRED' });
    await photoFor(tech, pkg.id);
    expect((await tech.patch(T(`/packages/${pkg.id}`)).send({ isArchived: true })).body.isArchived).toBe(true);
    const note = (await notesFor('admin@example.com')).find((n) => n.title === 'Package Picked Up')!;
    expect(note.body).toContain('Photos: 1');
    expect((await auditRows('archive'))[0]!.details).toContain('Marked as picked up');
    // A-TRK-08: the status route's "picked up" needs a photo too.
    const other = await newPackage(tech);
    expect((await tech.patch(T(`/packages/${other.id}/status`)).send({ status: 'picked_up' })).body.code).toBe('PHOTOS_REQUIRED');
    // TRK-101: with a photo, "picked up" sends the pickups message (once per 30 minutes).
    await photoFor(tech, other.id);
    expect((await tech.patch(T(`/packages/${other.id}/status`)).send({ status: 'picked_up' })).body.status).toBe('picked_up');
    const picked = (await notesFor('va@example.com')).filter((n) => n.kind === 'picked_up');
    expect(picked).toHaveLength(1);
    expect(picked[0]!.body).toContain(`Tracking #: ${other.trackingNumber}`);
  });

  it('TRK-033/040/041: manual statuses, cancel and restore, bulk restore', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const delivered = await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'delivered' });
    expect(delivered.body.actualDelivery).toBeTruthy();
    expect((await notesFor('tech@example.com')).find(n => n.kind === 'delivered')).toMatchObject({
      title: '📦 Package Tracking - Delivered', body: expect.stringMatching(/^Sonos Amp\nNextFab - [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/),
    });
    expect((await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'delivered' })).body.status).toBe('delivered'); // no-op
    expect((await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'flying' })).status).toBe(400);
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'canceled' });
    expect((await auditRows('cancel'))).toHaveLength(1);
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'pending' });
    expect((await auditRows('restore'))[0]!.details).toContain('Restored to Pending');
    await db.update(PT.packages).set({ status: 'processed' }).where(eq(PT.packages.id, pkg.id));
    expect((await tech.post(T('/packages/bulk-unarchive')).send({ packageIds: [pkg.id] })).body).toEqual({ unarchived: 1 });
    expect((await tech.get(T(`/packages/${pkg.id}`))).body.status).toBe('delivered');
  });

  it('TRK-058/059: refresh one or all from the carrier; archived, picked-up, processed and canceled are left alone (A-TRK-09)', async () => {
    process.env.UPS_CLIENT_ID = 'ups-id';
    process.env.UPS_CLIENT_SECRET = 'ups-secret';
    carrier = (url) => {
      if (url.includes('/security/v1/oauth/token')) return Response.json({ access_token: 'ups-token', expires_in: 3600 });
      if (url.includes('/api/track/v1/details/')) return Response.json({ trackResponse: { shipment: [{ package: [{ currentStatus: { code: 'D', description: 'Delivered' }, activity: [{ status: { type: 'D', code: 'KB', description: 'Delivered' }, location: { address: { city: 'Bryn Mawr', stateProvince: 'PA' } }, date: '20261209', time: '101500' }] }] }] } });
      return undefined;
    };
    const { tech } = await people();
    const live = await newPackage(tech);
    expect(live.status).toBe('delivered'); // fetched at creation (TRK-023)
    const picked = await newPackage(tech);
    await db.update(PT.packages).set({ status: 'picked_up', isArchived: true }).where(eq(PT.packages.id, picked.id));
    const refreshed = await tech.post(T(`/packages/${picked.id}/refresh`)).send({});
    expect(refreshed.body.status).toBe('picked_up');
    await db.update(PT.packages).set({ status: 'in_transit' }).where(eq(PT.packages.id, live.id));
    expect((await tech.post(T(`/packages/${live.id}/refresh`)).send({})).body.status).toBe('delivered');
    expect((await auditRows('refresh')).map((r) => r.details)).toContain(`Sonos Amp|${live.trackingNumber}|Refreshed tracking — status changed from in_transit to delivered`);
    await db.update(PT.packages).set({ status: 'in_transit' }).where(eq(PT.packages.id, live.id));
    expect((await tech.post(T('/packages/refresh-all')).send({})).body).toEqual({ refreshed: 1, total: 1 });
    expect(outbound.every((u) => u.startsWith('https://onlinetools.ups.com/'))).toBe(true);
  });
});

// =================================================================================================================
describe('Photos: private files behind login (TRK-043…049, A-TRK-03/23)', () => {
  it('upload, serve to signed-in people only, refuse other paths and non-images', async () => {
    const { tech, va } = await people();
    const pkg = await newPackage(tech);
    const path = await photoFor(tech, pkg.id);
    expect(path).toMatch(/^\/objects\/uploads\/[0-9a-f-]{36}$/);
    const served = await va.get(T(path));
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect((await request(app).get(T(path))).status).toBe(401);
    expect((await va.post(T('/uploads/request-url')).send({ name: 'x.png' })).status).toBe(403); // view cannot upload
    // Paths that are not ProTech OS uploads are refused (A-TRK-05).
    expect((await tech.post(T(`/packages/${pkg.id}/photos`)).send({ photoUrl: 'https://evil.example/x.png' })).status).toBe(400);
    expect((await tech.post(T(`/packages/${pkg.id}/photos`)).send({ photoUrl: '/objects/../../etc/passwd' })).status).toBe(400);
    const url = await tech.post(T('/uploads/request-url')).send({ name: 'x.txt' });
    expect((await tech.put(url.body.uploadURL).set('Content-Type', 'text/plain').send(Buffer.from('not a photo'))).status).toBe(400);
    expect((await auditRows('add_photo'))[0]!.details).toBe(`Sonos Amp|${pkg.trackingNumber}|Photo taken (now 1 photo(s))`);
    expect((await notesFor('admin@example.com')).map((n) => n.title)).toContain('Package Photo Added');
  });

  it('two uploads at once keep both photos; remove one; the file stays (A-TRK-23, TRK-045)', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const [p1, p2] = await Promise.all([photoFor(tech), photoFor(tech)]);
    await Promise.all([p1, p2].map((p) => tech.post(T(`/packages/${pkg.id}/photos`)).send({ photoUrl: p })));
    expect(((await tech.get(T(`/packages/${pkg.id}`))).body.photos as string[]).sort()).toEqual([p1, p2].sort());
    const removed = await tech.delete(T(`/packages/${pkg.id}/photos`)).send({ photoUrl: p1 });
    expect(removed.body.photos).toEqual([p2]);
    expect((await auditRows('remove_photo'))[0]!.details).toContain('Photo removed (now 1 photo(s))');
    expect((await tech.get(T(p1!))).status).toBe(200);
  });

  it('TRK-047: received photos: add, note only, link to a package in one audited step, delete', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const path = await photoFor(tech);
    const made = await tech.post(T('/unassigned-photos')).send({ photoUrl: path, notes: 'Dock' });
    expect(made.status).toBe(201);
    expect((await tech.post(T('/unassigned-photos')).send({ photoUrl: 'https://evil.example/x.png' })).status).toBe(400);
    const patched = await tech.patch(T(`/unassigned-photos/${made.body.id}`)).send({ notes: 'Front door', photoUrl: 'https://evil.example/x.png' });
    expect(patched.body).toMatchObject({ notes: 'Front door', photoUrl: path });
    expect((await tech.post(T(`/unassigned-photos/${made.body.id}/assign`)).send({ packageId: pkg.id })).body.message).toBe('Photo assigned to package successfully');
    expect((await tech.get(T(`/packages/${pkg.id}`))).body.photos).toEqual([path]);
    expect((await tech.get(T('/unassigned-photos'))).body).toEqual([]);
    expect((await auditRows('add_photo')).map((r) => r.details)).toContain(`Sonos Amp|${pkg.trackingNumber}|Photo linked from received photos (now 1 photo(s))`);
    const other = await tech.post(T('/unassigned-photos')).send({ photoUrl: await photoFor(tech) });
    expect((await tech.delete(T(`/unassigned-photos/${other.body.id}`))).status).toBe(204);
  });
});

// =================================================================================================================
describe('Labels (TRK-050/051)', () => {
  it('serializes competing first assignments and lets a user remove and reassign the label', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const a = (await tech.post(T('/labels')).send({ name: 'ADI' })).body;
    const b = (await tech.post(T('/labels')).send({ name: 'Amazon' })).body;
    const path = (id: string) => T(`/packages/${pkg.id}/labels/${id}`);
    const attempts = await Promise.all([tech.post(path(a.id)), tech.post(path(b.id))]);
    expect(attempts.map(r => r.status).sort()).toEqual([201, 409]);
    const [winner, other] = attempts[0].status === 201 ? [a.id, b.id] : [b.id, a.id];
    expect((await tech.post(path(winner))).status).toBe(201);
    expect(await auditRows('add_label')).toHaveLength(1);
    expect(await db.select().from(PT.packageLabels)).toHaveLength(1);
    expect((await tech.delete(path(winner))).status).toBe(204);
    expect((await tech.post(path(other))).status).toBe(201);
    await tech.delete(path(winner)); // A stale removal cannot clear the replacement.
    expect((await tech.get(T('/package-labels-map'))).body).toEqual({ [pkg.id]: [other] });
  });

  it('uses the same single legacy label for details, lists and filters, then clears it completely', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const a = (await tech.post(T('/labels')).send({ name: 'ADI' })).body;
    const b = (await tech.post(T('/labels')).send({ name: 'Amazon' })).body;
    await db.insert(PT.packageLabels).values([
      { id: 'b', packageId: pkg.id, labelId: b.id },
      { id: 'a', packageId: pkg.id, labelId: a.id },
    ]);
    const path = T(`/packages/${pkg.id}/labels`);
    expect((await tech.get(path)).body).toEqual([a]);
    expect((await tech.get(T('/packages/active'))).body[0].labels).toEqual([a]);
    expect((await tech.get(T('/package-labels-map'))).body).toEqual({ [pkg.id]: [a.id] });
    await db.update(PT.packages).set({ status: 'processed' }).where(eq(PT.packages.id, pkg.id));
    expect((await tech.get(T(`/packages/processed?label=${a.id}`))).body.packages[0].labels).toEqual([a]);
    expect((await tech.get(T(`/packages/processed?label=${b.id}`))).body.total).toBe(0);
    expect((await tech.delete(`${path}/${a.id}`)).status).toBe(204);
    expect((await tech.get(path)).body).toEqual([]);
  });

  it('shared labels: create, rename, recolor, tag once, untag, delete; audited tagging', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech);
    const label = (await tech.post(T('/labels')).send({ name: 'ADI', color: '#1565C0' })).body;
    expect((await tech.post(T('/labels')).send({ name: '' })).status).toBe(400);
    expect((await tech.patch(T(`/labels/${label.id}`)).send({ name: 'ADI Global', color: '#000000', userId: 'x' })).body).toMatchObject({ name: 'ADI Global', color: '#000000' });
    await tech.post(T(`/packages/${pkg.id}/labels/${label.id}`));
    await tech.post(T(`/packages/${pkg.id}/labels/${label.id}`));
    expect(await db.select().from(PT.packageLabels)).toHaveLength(1);
    expect((await tech.get(T('/package-labels-map'))).body).toEqual({ [pkg.id]: [label.id] });
    expect((await auditRows('add_label'))[0]!.details).toBe(`Sonos Amp|${pkg.trackingNumber}|Tagged with label "ADI Global"`);
    await tech.delete(T(`/packages/${pkg.id}/labels/${label.id}`));
    expect((await auditRows('remove_label'))).toHaveLength(2 - 1);
    expect((await tech.delete(T(`/labels/${label.id}`))).status).toBe(204);
  });
});

// =================================================================================================================
describe('Notifications instead of Slack (D-16, TRK-099…102)', () => {
  it('go to everyone with ProTrack access, once per 30 minutes per package and status, and obey the switches', async () => {
    const { admin, tech } = await people();
    const pkg = await newPackage(tech);
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'out_for_delivery' });
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'in_transit' });
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'out_for_delivery' });
    for (const email of ['admin@example.com', 'pm@example.com', 'tech@example.com', 'va@example.com']) {
      expect((await notesFor(email)).filter((n) => n.title.startsWith('🚚 Out for Delivery')), email).toHaveLength(1);
    }
    const note = (await notesFor('va@example.com')).find((n) => n.title.startsWith('🚚'))!;
    expect(note).toMatchObject({ module: 'protrack', url: '/protrack', body: `P.O.: Smith\nTracking #: ${pkg.trackingNumber}\nCarrier: Ups\nName: Sonos Amp` });
    // Switches (TRK-102): the delivered switch off → no delivered message; master off → nothing.
    await admin.patch(T('/settings')).send({ slackDeliveredNotifications: false });
    await tech.patch(T(`/packages/${pkg.id}/status`)).send({ status: 'delivered' });
    expect((await notesFor('admin@example.com')).filter((n) => n.kind === 'delivered')).toHaveLength(0);
    await admin.patch(T('/settings')).send({ slackNotificationsEnabled: false });
    await newPackage(tech);
    expect((await notesFor('admin@example.com')).filter((n) => n.kind === 'new_package')).toHaveLength(1);
    expect((await auditRows('settings_update')).map((r) => r.details)).toEqual(expect.arrayContaining(['Updated settings: slackDeliveredNotifications', 'Updated settings: slackNotificationsEnabled']));
    // No Slack or push host is ever called.
    expect(outbound).toEqual([]);
  });
});

// =================================================================================================================
describe('Gmail through ProTech’s Google client (Q4, TRK-061…065, TRK-093)', () => {
  it('without Google settings or a mailbox: "not configured", "Gmail not connected", and the job skips', async () => {
    const { admin, tech } = await people();
    expect((await admin.get(T('/email/status'))).body).toEqual({ connected: false, email: null, configured: false });
    expect((await admin.get(T('/gmail/auth'))).status).toBe(400);
    expect((await tech.post(T('/email/scan')).send({})).body.message).toBe('Gmail not connected');
    await admin.patch(T('/email/settings')).send({ emailScanEnabled: true, emailScanInterval: '15min' });
    expect(await runJob(db, 'protrack-email-checks')).toMatchObject({ status: 'ok', detail: expect.stringContaining('Gmail is not connected') });
  });

  it('connect: read-only scope, one-time state, sealed tokens; bad or reused state; disconnect', async () => {
    const { admin } = await people();
    googleOn();
    const calls = fakeGoogle();
    const start = await admin.get(T('/gmail/auth'));
    const auth = new URL(start.body.authUrl);
    expect(auth.origin + auth.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(auth.searchParams.get('scope')).toBe(GMAIL_SCOPES.join(' '));
    expect(auth.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/userinfo.email');
    expect(auth.searchParams.get('redirect_uri')).toBe('https://os.example.com/api/protrack/gmail/callback');
    expect(auth.searchParams.get('access_type')).toBe('offline');
    const state = auth.searchParams.get('state')!;
    expect((await admin.get(T('/gmail/callback?code=abc&state=wrong'))).headers.location).toBe('/protrack?gmail_error=invalid_state');
    expect((await admin.get(T('/gmail/callback?state=x'))).headers.location).toBe('/protrack?gmail_error=missing_params');
    expect((await admin.get(T(`/gmail/callback?code=abc&state=${state}`))).headers.location).toBe('/protrack?gmail_connected=true');
    expect((await admin.get(T(`/gmail/callback?code=abc&state=${state}`))).headers.location).toBe('/protrack?gmail_error=invalid_state'); // one-time
    const row = await ptUser('admin@example.com');
    expect(row.gmailEmail).toBe('orders@protech.example');
    expect(row.gmailAccessToken).not.toContain('new-access'); // sealed, never plain
    expect(storedGmailTokens(row)).toEqual({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    expect((await admin.get(T('/email/status'))).body).toEqual({ connected: true, email: 'orders@protech.example', configured: true });
    expect((await auditRows('gmail_connect'))[0]!.details).toBe('Connected Gmail account: orders@protech.example');
    // Only the token and userinfo endpoints were called, never the Gmail API, and nothing but GET reached Gmail.
    expect(calls.map((c) => `${c.method} ${new URL(c.url).host}${new URL(c.url).pathname}`)).toEqual(['POST oauth2.googleapis.com/token', 'GET www.googleapis.com/oauth2/v2/userinfo']);
    // Expired state.
    const again = new URL((await admin.get(T('/gmail/auth'))).body.authUrl).searchParams.get('state')!;
    await db.update(PT.gmailOauthStates).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await admin.get(T(`/gmail/callback?code=abc&state=${again}`))).headers.location).toBe('/protrack?gmail_error=expired_state');
    // Disconnect clears tokens and switches scanning off.
    await admin.patch(T('/email/settings')).send({ emailScanEnabled: true, emailScanInterval: '15min' });
    expect((await admin.post(T('/gmail/disconnect')).send({})).body).toEqual({ success: true });
    const cleared = await ptUser('admin@example.com');
    expect(cleared).toMatchObject({ gmailAccessToken: null, gmailRefreshToken: null, gmailEmail: null, emailScanEnabled: false });
  });

  it('TRK-063/086/089: Scan now reads mail and reconciles: Amazon order, B&H shipment, labels, events, notifications', async () => {
    const { admin } = await people();
    await connectGmail(admin);
    const mail: Mail[] = [
      amazonConfirm('111-2222222-3333333'),
      { id: 'bh-1', from: 'B&H Photo <ord-status@bhphotovideo.com>', subject: 'B&H Photo Order #1131735510 Shipped', body: 'Boxes: 1\nTracking #1: 539922665327\nShipping Method: Fdx Home Delivery\nItem Qty Item Description\nUBU7PROXGSUS 1 U7 Pro XGS Wi-Fi 7 Access Point (White)\nUpon receipt of your order, please check all contents.' },
      { id: 'ui-1', from: 'Ubiquiti <store@ui.com>', subject: 'Your order has shipped', body: 'Tracking 1Z999AA10123456784 Order Details 1 item SuperLink Gateway 1 $142.00' },
    ];
    const calls = fakeGoogle(mail);
    const res = await admin.post(T('/email/scan')).send({});
    expect(res.body).toMatchObject({ success: true, packagesFound: 3 });
    const pkgs = await db.select().from(PT.packages);
    const amazon = pkgs.find((p) => p.carrier === 'amazon')!;
    expect(amazon).toMatchObject({ trackingNumber: '111-2222222-3333333', status: 'pending', name: 'Sonos Era 100 Speaker', fromEmail: true });
    const bh = pkgs.find((p) => p.trackingNumber === '539922665327')!;
    expect(bh).toMatchObject({ carrier: 'fedex', status: 'in_transit', name: 'U7 Pro XGS Wi-Fi 7 Access Point (White)' });
    expect(pkgs.find((p) => p.trackingNumber === '1Z999AA10123456784')).toMatchObject({name:'SuperLink Gateway', carrier:'ups'});
    const labelNames = (await admin.get(T(`/packages/${amazon.id}/labels`))).body.map((l: PT.Label) => l.name);
    expect(labelNames).toEqual(['Amazon']);
    expect((await admin.get(T(`/packages/${bh.id}/labels`))).body.map((l: PT.Label) => l.name)).toEqual(['B&H Photo']);
    const colors = Object.fromEntries((await db.select().from(PT.labels)).map((l) => [l.name, l.color]));
    expect(colors).toMatchObject({ Amazon: '#FF9900', 'Home Depot': '#F96302', 'Snap AV': '#0066CC', 'Origin Acoustics': '#00897B', 'B&H Photo': '#D71920', ADI: '#1565C0' });
    expect((await admin.get(T(`/packages/${amazon.id}/events`))).body.map((e: PT.TrackingEvent) => e.description)).toEqual(['Order placed']);
    expect((await notesFor('pm@example.com')).filter((n) => n.title.startsWith('📦 New Package Added'))).toHaveLength(3);
    expect((await auditRows('email_scan'))[0]!.details).toBe('Email scan found 3 new package(s)');
    expect((await ptUser('admin@example.com')).lastEmailScan).toBeTruthy();
    // Read-only: every Gmail call was a GET to list or read messages (never modify, trash, send or label).
    const gmailCalls = calls.filter((c) => new URL(c.url).host === 'gmail.googleapis.com');
    expect(gmailCalls.length).toBeGreaterThan(0);
    expect(gmailCalls.every((c) => c.method === 'GET' && /^\/gmail\/v1\/users\/me\/messages(\/[^/]+)?$/.test(new URL(c.url).pathname))).toBe(true);
    // The broad search covers Spam/Trash and 30 days (TRK-064).
    const broad = new URL(gmailCalls[0]!.url);
    expect(broad.searchParams.get('includeSpamTrash')).toBe('true');
    expect(broad.searchParams.get('q')).toMatch(/^in:anywhere after:\d+ \(/);

    // A later shipped email moves the Amazon order forward; a hand-edited name is kept (TRK-025/072/088).
    await admin.patch(T(`/packages/${amazon.id}`)).send({ name: 'Theater speaker' });
    fakeGoogle([{ id: 'amz-ship', from: 'Amazon.com <shipment-tracking@amazon.com>', subject: 'Shipped: "Sonos Era 100 Speaker Black"', body: 'Order #111-2222222-3333333\nExpected Delivery Monday, December 21' + amazonLink('111-2222222-3333333') }]);
    expect((await admin.post(T('/email/scan')).send({})).body.packagesFound).toBe(0);
    const after = (await admin.get(T(`/packages/${amazon.id}`))).body;
    expect(after).toMatchObject({ status: 'in_transit', name: 'Theater speaker' });
    // Processed and canceled packages are never changed by a scan.
    await db.update(PT.packages).set({ status: 'canceled' }).where(eq(PT.packages.id, amazon.id));
    fakeGoogle([{ id: 'amz-del', from: 'Amazon.com <order-update@amazon.com>', subject: 'Delivered: "Sonos Era 100 Speaker"', body: 'Order #111-2222222-3333333\nYour package was delivered.' + amazonLink('111-2222222-3333333') }]);
    await admin.post(T('/email/scan')).send({});
    expect((await admin.get(T(`/packages/${amazon.id}`))).body.status).toBe('canceled');
  });

  it('turns a simulated shipment email into one delivery alert even after rescanning', async () => {
    const { admin } = await people();
    await connectGmail(admin);
    const number = '111-2222222-3333333';
    const scan = async () => {
      const res = await admin.post(T('/email/scan')).send({});
      expect(res.body.success).toBe(true);
      const rows = await db.select().from(PT.packages);
      expect(rows).toHaveLength(1);
      return rows[0]!;
    };
    fakeGoogle([amazonConfirm(number)]);
    await scan();
    fakeGoogle([{ id: 'test-ship', from: 'Amazon.com <shipment-tracking@amazon.com>',
      subject: 'Shipped: "Sonos Era 100 Speaker"', body: 'Order #' + number + amazonLink(number) + '\nExpected Delivery Monday, December 21' }]);
    expect((await scan()).status).toBe('in_transit');
    fakeGoogle([{ id: 'test-drop', from: 'Amazon.com <order-update@amazon.com>',
      subject: 'Delivered: "Sonos Era 100 Speaker"', body: 'Order #' + number + amazonLink(number) + '\nYour package was delivered.' }]);
    expect((await scan()).status).toBe('delivered');
    expect((await scan()).status).toBe('delivered');
    const deliveries = (await notesFor('admin@example.com')).filter(n=>n.kind==='delivered');
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({title: '📦 Package Tracking - Delivered',url:'/protrack'});
    expect(deliveries[0]!.body).toMatch(/^Sonos Era 100 Speaker\nNextFab - [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/);
    expect(outbound).toEqual([]);
  });

  it('separates named return mail, ignores estimates, and fills destinations without overriding corrections', async () => {
    const { admin } = await people();
    await connectGmail(admin);
    const incoming = await newPackage(admin, { deliveryLocation: "Ben's house" });
    const outbound = await newPackage(admin, { name: 'RETURN - Wall rack' });
    expect(outbound.isReturn).toBe(true);
    const vendor = 'orders@example.com';
    const ups = '1Z999AA10123456784';
    fakeGoogle([
      { id:'q01', from:vendor, subject:'Re: Shipping Estimate', body:'Item: Router\\nTracking: 1Z999AA10123456786' },
      { id:'r01', from:vendor, subject:'Return label for Wall rack', body:'Tracking: 1Z999AA10123456787' },
      { id:'u01', from:'store@ui.com', subject:'Order US1234567 shipped', body:'Order Details 3 items Camera G6 Pro Turret (Black) 3 $1,683.00' },
      { id:'s01', from:vendor, subject:'Shipped', body:'Tracking: '+ups+' Ship to: 1800 North American Avenue' },
      { id:'s02', from:vendor, subject:'Shipped', body:'Tracking: '+incoming.trackingNumber+' Ship to: 1800 N American St' },
    ]);
    expect((await admin.post(T('/email/scan')).send({})).body.packagesFound).toBe(1);
    const { items } = (await admin.get(T('/email/review'))).body;
    expect(items).toHaveLength(2);
    expect(items).toContainEqual(expect.objectContaining({title:'(3) Camera G6 Pro Turret (Black)',isReturn:false}));
    const review = items.find((i:{isReturn:boolean}) => i.isReturn);
    expect(review).toMatchObject({title:'Wall rack'});
    const resolve = (trackingNumber:string) => admin.post(T('/email/review/'+review.id)).send({trackingNumber});
    expect((await resolve(incoming.trackingNumber)).status).toBe(409);
    expect((await resolve(outbound.trackingNumber)).status).toBe(200);
    const active = (await admin.get(T('/packages/active'))).body;
    expect(active).toHaveLength(2);
    expect(active).toContainEqual(expect.objectContaining({trackingNumber:ups,deliveryLocation:'NextFab'}));
    expect(active).toContainEqual(expect.objectContaining({id:incoming.id,deliveryLocation:"Ben's house"}));
  });

  it('reads every page, keeps store orders private, and resolves without opening links or creating phantom packages',async()=>{
    const {admin,tech}=await people();
    await connectGmail(admin);
    const store={from:'UniFi <store@ui.com>',body:'<a href="https://store.ui.com/us/en/order/secret/status">View Order</a>'};
    const calls=fakeGoogle([
      {...store,id:'a01',subject:'Order US1234567 confirmed'},
      {...store,id:'a02',subject:'Order US1234567 shipped'},
      {...store,id:'a03',subject:'Order US7654321 shipped',labels:['TRASH']},
      {...store,id:'a04',subject:'Order US1000000 shipped',labels:['SPAM']},
    ],{pageSize:2});
    const scan=()=>admin.post(T('/email/scan')).send({});
    expect((await scan()).body.packagesFound).toBe(0);
    const review=()=>admin.get(T('/email/review'));
    const {items}= (await review()).body;
    expect(items).toHaveLength(2);
    expect(items).toEqual(expect.arrayContaining([expect.objectContaining({order:'US1234567',source:'UniFi',reason:'portal'})]));
    expect(JSON.stringify(items)).not.toContain('secret');
    expect((await tech.get(T('/email/review'))).status).toBe(403);
    expect(outbound).toEqual([]);
    const route=T('/email/review/'+items[0].id);
    expect((await tech.post(route).send({dismiss:true})).status).toBe(403);
    expect((await admin.post(route).send({trackingNumber:'does-not-exist'})).status).toBe(404);
    const existing=await newPackage(tech);
    expect((await admin.post(route).send({trackingNumber:existing.trackingNumber})).status).toBe(200);
    expect((await admin.post(T('/email/review/'+items[1].id)).send({dismiss:true})).status).toBe(200);
    await scan();
    expect((await review()).body.items).toEqual([]);
    expect(calls.filter(c=>c.url.includes('/messages/a'))).toHaveLength(4);
    expect((await tech.delete(T('/packages/' + existing.id))).status).toBe(204);
    fakeGoogle([{ ...store, id: 'repeat', subject: 'Order ' + items[0].order + ' shipped' }]);
    expect((await scan()).status).toBe(200);
    expect((await review()).body.items).toEqual([]);
  });

  it('tracks distinct Amazon shipment links under the same order without misdelivering the first parcel',async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const order='111-1234567-0000000';
    const scan=async(id:string, shipment:string, delivered:boolean)=>{
      fakeGoogle([{id,from:delivered?'order-update@amazon.com':'shipment-tracking@amazon.com',
        subject:delivered?'Delivered: "Speaker"':'Shipped: "Speaker"',
        body:'Order #'+order+'\n<a href="https://business.amazon.com/abredir/progress-tracker/package?orderId='+order+'&shipmentId='+shipment+'">Track</a>'}]);
      expect((await admin.post(T('/email/scan')).send({})).status).toBe(200);
    };
    await scan('c01','ParcelOne',false);
    await scan('c02','ParcelTwo',true);
    const rows = () => db.select().from(PT.packages).where(eq(PT.packages.amazonOrderRef, order));
    expect((await admin.get(T('/email/review'))).body.items).toEqual([]);
    expect(await rows()).toHaveLength(2);
    expect((await rows()).find(p => p.trackingNumber === order)?.status).toBe('in_transit');
    expect((await rows()).find(p => p.trackingNumber !== order)?.status).toBe('delivered');
    await scan('c03','ParcelOne',true);
    await scan('c04','ParcelOne',true);
    expect((await rows()).map(p => p.status)).toEqual(['delivered', 'delivered']);
    expect((await notesFor('admin@example.com')).filter(n=>n.kind==='delivered')).toHaveLength(2);
  });

  it('separates boxes by packageIndex even when the Amazon shipment ID repeats', async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const order='111-1234567-0000000';
    const body='Order #'+order+amazonLink(order)+'&packageIndex=';
    fakeGoogle([
      {id:'a1',from:'shipment-tracking@amazon.com',subject:'Shipped: "Speaker"',body:body+'0'},
      {id:'a2',from:'shipment-tracking@amazon.com',subject:'Shipped: "Speaker"',body:body+'1'},
      {id:'a3',from:'order-update@amazon.com',subject:'Delivered: "Speaker"',body:body+'1'},
      {id:'a4',from:'order-update@amazon.com',subject:'Delivered: "Speaker"',body:body+'0'+amazonLink(order)+'&packageIndex=1'},
    ]);
    expect((await admin.post(T('/email/scan')).send({})).body.packagesFound).toBe(2);
    const rows=await db.select().from(PT.packages);
    expect(rows.find(p=>p.amazonPackageRef==='email:0')?.status).toBe('in_transit');
    expect(rows.find(p=>p.amazonPackageRef==='email:1')?.status).toBe('delivered');
    expect((await admin.get(T('/email/review'))).body.items[0]).toMatchObject({reason:'split',order});
    expect((await notesFor('admin@example.com')).filter(n=>n.kind==='delivered')).toHaveLength(1);
  });

  it('holds ambiguous or unverified Amazon delivery notices for review', async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const order='111-1234567-0000000';
    const delivery = {from:'order-update@amazon.com', subject:'Delivered: "Speaker"',body:'Order #'+order};
    fakeGoogle([amazonConfirm(order),
      {...delivery,id:'missing-link'},
      {...delivery,id:'bad-auth',auth:'mx.google.com; dmarc=fail header.from=amazon.com',body:delivery.body+amazonLink(order)},
      {...delivery,id:'mixed',body:delivery.body+amazonLink(order)+amazonLink(order,'second')},
      {...delivery,id:'numbers',body:delivery.body+amazonLink(order)+'\nUPS 1Z999AA10123456784 and UPS 1Z999AA10123456785'},
    ]);
    expect((await admin.post(T('/email/scan')).send({})).body.packagesFound).toBe(1);
    const [row]=await db.select().from(PT.packages);
    expect(row?.status).toBe('pending');
    expect((await admin.get(T('/email/review'))).body.items.map((m:{reason:string})=>m.reason)).toEqual(expect.arrayContaining(['validation','split']));
    expect((await notesFor('admin@example.com')).filter(n=>n.kind==='delivered')).toHaveLength(0);
  });

  it('promotes tracking on the same Amazon row and preserves a real UPS number on future mail', async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const order='111-1234567-0000000';
    const body='Order #'+order+amazonLink(order);
    const scan=()=>admin.post(T('/email/scan')).send({});
    fakeGoogle([amazonConfirm(order)]);
    await scan();
    const [first] = await db.select().from(PT.packages);
    fakeGoogle([{id:'amazon-ups',from:'shipment-tracking@amazon.com',subject:'Shipped: "Speaker"',body:body+'\nUPS 1Z999AA10123456784'}]);
    await scan();
    fakeGoogle([{id:'amazon-ups-delivery',from:'order-update@amazon.com',subject:'Delivered: "Speaker"',body}]);
    await scan();
    const rows = await db.select().from(PT.packages);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({id:first!.id,trackingNumber:'1Z999AA10123456784',carrier:'ups',amazonOrderRef:order,status:'delivered'});
  });

  it('permanent deletion suppresses repeat Gmail, report and review notices while retaining sibling boxes', async () => {
    const { admin } = await people();
    const user = await connectGmail(admin);
    const order = '111-1234567-0000000';
    const shipmentId = 'firstShipment';
    const boxes = amazonReportPackages([{
      orderId: order, shipmentId, shipmentStatus: 'SHIPPED', deliveryStatus: 'DELIVERED', shippedAt: new Date(),
      expectedDelivery: null, packages: [
        { packageId: '1', trackingId: 'TBA123456789012', carrierName: 'Amazon Logistics', titles: ['Speaker'] },
        { packageId: '2', trackingId: 'TBA123456789013', carrierName: 'Amazon Logistics', titles: ['Cable'] },
      ],
    }]);
    const reconcile = () => reconcileScanResults(user.id, { packages: boxes, cancelledOrders: new Set() });
    expect(await reconcile()).toBe(2);
    const [first] = await db.select().from(PT.packages).where(eq(PT.packages.amazonPackageRef, '1'));
    expect((await admin.delete(T('/packages/' + first.id))).status).toBe(204);
    expect(await reconcile()).toBe(0);
    fakeGoogle([
      { id: 'no-box', from: 'order-update@amazon.com', subject: 'Delivered: "Speaker"', body: 'Order #' + order + amazonLink(order, shipmentId) },
      { id: 'missing', from: 'order-update@amazon.com', subject: 'Delivered: "Speaker"', body: 'Order #' + order },
    ]);
    expect((await admin.post(T('/email/scan')).send({})).status).toBe(200);
    expect((await admin.get(T('/email/review'))).body.items).toEqual([]);
    expect(await db.select().from(PT.packages)).toMatchObject([{ amazonPackageRef: '2', status: 'in_transit' }]);
  });

  it('a deleted order-only Amazon placeholder cannot return under a new carrier ID', async () => {
    const { admin } = await people();
    await connectGmail(admin);
    const order = '111-1234567-0000000';
    const pkg = await newPackage(admin, { trackingNumber: order, carrier: 'amazon' });
    expect((await admin.delete(T('/packages/' + pkg.id))).status).toBe(204);
    fakeGoogle([{ id: 'amazon-ups', from: 'shipment-tracking@amazon.com', subject: 'Shipped: "Speaker"',
      body: 'Order #' + order + amazonLink(order) + '\nUPS 1Z999AA10123456784' }]);
    expect((await admin.post(T('/email/scan')).send({})).status).toBe(200);
    expect(await db.select().from(PT.packages)).toHaveLength(0);
  });

  it('links report boxes with shipment mail, never applying one delivery to ambiguous siblings', async()=>{
    const {admin}=await people();
    const user=await connectGmail(admin);
    const order='111-1234567-0000000';
    const shipmentId='firstShipment';
    const boxes=amazonReportPackages([{
      orderId:order, shipmentId, shipmentStatus:'SHIPPED', deliveryStatus:'DELIVERED', shippedAt:new Date(),
      expectedDelivery:null, packages:[
        {packageId:'1',trackingId:'TBA123456789012',carrierName:'Amazon Logistics',titles:['Speaker']},
        {packageId:'2',trackingId:'TBA123456789013',carrierName:'Amazon Logistics',titles:['Cable']},
      ],
    }]);
    const reconcile=()=>reconcileScanResults(user.id,{packages:boxes,cancelledOrders:new Set()});
    expect(await reconcile()).toBe(2);
    expect(await reconcile()).toBe(0);
    expect(await notesFor('admin@example.com')).toEqual([]);
    const delivery={from:'order-update@amazon.com',subject:'Delivered: "Speaker"',body:'Order #'+order+amazonLink(order,shipmentId)};
    fakeGoogle([{...delivery,id:'no-box'},{...delivery,id:'known-box',body:delivery.body+'\nTracking ID: TBA123456789012'}]);
    await admin.post(T('/email/scan')).send({});
    expect((await admin.get(T('/email/review'))).body.items[0]).toMatchObject({reason:'split',order});
    const rows=await db.select().from(PT.packages);
    expect(rows).toHaveLength(2);
    expect(rows.find(p=>p.amazonPackageRef==='1')?.status).toBe('delivered');
    expect(rows.find(p=>p.amazonPackageRef==='2')?.status).toBe('in_transit');
    expect((await notesFor('admin@example.com')).filter(n=>n.kind==='delivered')).toHaveLength(1);
  });

  it('only advances on authenticated carrier mail and keeps uncertain numbers for review',async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const from='no-reply@notifications.ups.com';
    const subject='UPS Update: Your package was delivered';
    const body='Tracking 1Z999AA10123456784';
    fakeGoogle([{id:'a05',from,subject,body},{id:'a06',from:'vendor@example.com',subject:'Shipping update',body:'Tracking number: 123456789012'}]);
    const scan=()=>admin.post(T('/email/scan')).send({});
    await scan();
    const [row]=await db.select().from(PT.packages);
    expect(row?.status).toBe('pending');
    expect((await admin.get(T('/email/review'))).body.items).toEqual([expect.objectContaining({reason:'validation'}),expect.objectContaining({reason:'validation'})]);
    expect((await admin.post(T('/packages/refresh-all')).send({})).body.refreshed).toBe(0);
    expect((await db.select().from(PT.packages))[0]?.lastUpdated).toEqual(row?.lastUpdated);
    const auth='mx.google.com; dmarc=pass header.from=notifications.ups.com';
    fakeGoogle([{id:'a07',from,subject,body,auth}]);
    await scan();
    await scan();
    expect((await db.select().from(PT.packages))[0]?.status).toBe('delivered');
    expect((await notesFor('admin@example.com')).filter(n=>n.kind==='delivered')).toHaveLength(1);
  });

  it('resumes a larger backlog and quietly catches up on old notices without opening vendor links',async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const date=new Date(Date.now()-48*3600_000).toUTCString();
    const old={from:'store@ui.com',subject:'Order US8301000 shipped',date,body:'Tracking 1Z999AA10123456784'};
    const mail=Array.from({length:82},(_,i)=>({...old,id:(1000+i).toString(16),subject:'Order US'+(8301000+i)+' shipped',body:'View order'}));
    const calls=fakeGoogle([...mail,{...old,id:'fffe'},{...old,id:'ffff',labels:['SENT']}]);
    const run=()=>admin.post(T('/email/scan')).send({});
    expect((await run()).body.packagesFound).toBe(1);
    expect((await run()).body.packagesFound).toBe(0);
    expect((await admin.get(T('/email/review'))).body.items).toHaveLength(81);
    expect(calls.filter(c=>c.url.includes('/messages/'))).toHaveLength(84);
    expect(await notesFor('admin@example.com')).toHaveLength(0);
    expect(outbound).toEqual([]);
  });

  it('isolates a message failure, retries it, and matches carrier tracking from a wrapped link offline',async()=>{
    const {admin}=await people();
    await connectGmail(admin);
    const message={id:'c80',from:'updates@vendor.example',subject:'Your package shipped',
      body:'<a href="https://example.test/go?url='+encodeURIComponent('https://www.fedex.com/fedextrack/?trknbr=123456789012')+'">Track</a>'};
    fakeGoogle([message,{...message,id:'c81',body:'Track your shipment'}]);
    const scan=()=>admin.post(T('/email/scan')).send({});
    const {queueMail}=await import('../../server/protrack/mail-intake');
    await queueMail(await ptUser('admin@example.com'),['c82']);
    expect((await scan()).body.packagesFound).toBe(1);
    expect((await admin.get(T('/email/review'))).body.items.map((x:any)=>x.reason).sort()).toEqual(['error','missing']);
    fakeGoogle([{...message,id:'c82'}]);
    expect((await scan()).body.packagesFound).toBe(0);
    expect((await admin.get(T('/email/review'))).body.items).toHaveLength(1);
    expect(outbound).toEqual([]);
  });

  it('TRK-093: an expired access token is refreshed and saved sealed', async () => {
    const { admin } = await people();
    const row = await connectGmail(admin);
    await db.update(PT.users).set({ gmailTokenExpiry: new Date(Date.now() - 60_000) }).where(eq(PT.users.id, row.id));
    const calls = fakeGoogle([]);
    expect((await admin.post(T('/email/scan')).send({})).body.success).toBe(true);
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://oauth2.googleapis.com/token' });
    expect(new URLSearchParams(calls[0]!.body).get('grant_type')).toBe('refresh_token');
    const saved = await ptUser('admin@example.com');
    expect(storedGmailTokens(saved).accessToken).toBe('refreshed-access');
    expect(saved.gmailTokenExpiry!.getTime()).toBeGreaterThan(Date.now());
  });

  it('a write to Gmail is refused unless OUTBOUND_ENABLED=true (there is none in the app)', async () => {
    googleOn();
    const sent: string[] = [];
    setGoogleFetch(async (url, init) => { sent.push(`${init.method} ${url}`); return new Response('{}'); });
    const modify = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/abc/modify';
    await expect(googleCall(modify, { method: 'POST', body: '{"addLabelIds":["ADI"]}' })).rejects.toThrow('Changing mail in Gmail is switched off');
    expect(sent).toEqual([]);
    process.env.OUTBOUND_ENABLED = 'true';
    resetEnvCache();
    await googleCall(modify, { method: 'POST', body: '{}' });
    expect(sent).toEqual([`POST ${modify}`]);
    // And the scanner has no such call: no label, trash, send or modify request anywhere in ProTrack's Gmail code.
    const source = readFileSync('server/protrack/gmail.ts', 'utf8') + readFileSync('server/protrack/gmail-transport.ts', 'utf8');
    expect(source).not.toMatch(/\.(modify|batchModify|trash|untrash|send|insert|import)\(|labels\.(create|update|patch|delete)|\/(modify|batchModify|trash|send)\b/);
  });
});

// =================================================================================================================
describe('One scan service, one lock, the email-check job (A-TRK-06/07, TRK-092…097)', () => {
  it('a manual scan and the job never run at once for the same mailbox', async () => {
    const { admin } = await people();
    const row = await connectGmail(admin);
    await admin.patch(T('/email/settings')).send({ emailScanEnabled: true, emailScanInterval: '15min' });
    fakeGoogle([]);
    const owner = await acquireScanLock(row.id);
    expect(owner).toBeTruthy();
    await requestScan(row.id);
    expect((await admin.post(T('/email/scan')).send({})).status).toBe(409);
    expect((await runJob(db, 'protrack-email-checks')).detail).toContain('a scan is already running');
    await releaseScanLock(row.id, owner!);
    expect((await admin.post(T('/email/scan')).send({})).status).toBe(200);
  });

  it('the job scans due mailboxes (start-to-start), then refreshes carriers; a requested scan runs at once', async () => {
    const { admin } = await people();
    const row = await connectGmail(admin);
    fakeGoogle([amazonConfirm('222-3333333-4444444')]);
    // Scanning off → nothing; manual interval → not due.
    expect((await runJob(db, 'protrack-email-checks')).detail).toBe('No mailbox has scanning switched on');
    await admin.patch(T('/email/settings')).send({ emailScanEnabled: true, emailScanInterval: 'manual' });
    expect((await runJob(db, 'protrack-email-checks')).detail).toBe('No scan due');
    await admin.patch(T('/email/settings')).send({ emailScanInterval: '15min' });
    const first = await runJob(db, 'protrack-email-checks');
    expect(first.detail, first.detail).toContain('1 new, 0 refreshed'); // Amazon uses mail only.
    // Not due again until 15 minutes after the last start.
    expect((await runJob(db, 'protrack-email-checks')).detail).toBe('No scan due');
    const [state] = await db.select().from(PT.scanState).where(eq(PT.scanState.userId, row.id));
    expect(isScanOverdue({ ...(await ptUser('admin@example.com')) }, state!.lastStartedAt)).toBe(false);
    await db.update(PT.scanState).set({ lastStartedAt: new Date(Date.now() - 16 * 60_000) });
    await db.update(PT.users).set({ lastEmailScan: new Date(Date.now() - 16 * 60_000) });
    expect((await runJob(db, 'protrack-email-checks')).detail).toContain('0 new');
    // A bot's requested scan runs on the next job run even when not due (TRK-097 / scan_email).
    await requestScan(row.id);
    expect((await runJob(db, 'protrack-email-checks')).detail).toContain('0 new');
    // Opening the dashboard asks for an overdue scan (TRK-097).
    await db.update(PT.scanState).set({ lastStartedAt: new Date(Date.now() - 16 * 60_000), requestedAt: null });
    await db.update(PT.users).set({ lastEmailScan: new Date(Date.now() - 16 * 60_000) });
    await admin.get(T('/email/settings'));
    expect((await db.select().from(PT.scanState))[0]!.requestedAt).toBeTruthy();
  });

  it('is registered with a matching Vercel cron, as is the Projects package sweep', () => {
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    for (const name of ['protrack-email-checks', 'projects-package-sync']) {
      const job = listJobs().find((j) => j.name === name)!;
      expect(job, name).toBeTruthy();
      expect(crons).toContainEqual({ path: `/api/jobs/${name}`, schedule: job.schedule });
    }
    expect(listJobs().find((j) => j.name === 'protrack-email-checks')!.schedule).toBe('* * * * *');
  });
});

// =================================================================================================================
describe('Vendor labels and one package per number in a scan (TRK-085, TRK-090)', () => {
  it('TRK-090: scheduled maintenance repairs historical labels once daily, never on a cold page load', async () => {
    const { tech } = await people();
    await tech.get(T('/auth/user'));
    const me = await ptUser('tech@example.com');
    const [origin] = await db.insert(PT.packages).values({ userId: me.id, trackingNumber: '777777777777', carrier: 'fedex', name: 'Origin Acoustics Package' }).returning();
    const [bh] = await db.insert(PT.packages).values({ userId: me.id, trackingNumber: '888888888888', carrier: 'fedex', name: 'U7 Pro', emailSubject: 'B&H Photo Order #1 Shipped' }).returning();
    const [unifi] = await db.insert(PT.labels).values({ userId: me.id, name: 'UniFi', color: '#000000' }).returning();
    await db.insert(PT.packageLabels).values({ packageId: bh!.id, labelId: unifi!.id });
    const manual = await newPackage(tech);
    const cleared = await newPackage(tech);
    for (const pkg of [manual, cleared]) {
      await db.update(PT.packages).set({ emailSubject: 'B&H Photo Order #2 Shipped' }).where(eq(PT.packages.id, pkg.id));
      await tech.post(T(`/packages/${pkg.id}/labels/${unifi!.id}`));
    }
    await tech.delete(T(`/packages/${cleared.id}/labels/${unifi!.id}`));
    resetProtrackApp();
    const names = async (id: string) => (await tech.get(T(`/packages/${id}/labels`))).body.map((l: PT.Label) => l.name).sort();
    const history = vi.spyOn(storage, 'getPackages');
    try {
      expect((await tech.get(T('/auth/user'))).status).toBe(200);
      expect((await tech.get(T('/packages/active'))).status).toBe(200);
      expect(history).not.toHaveBeenCalled();
      expect(await names(origin!.id)).toEqual([]);
      expect(await names(bh!.id)).toEqual(['UniFi']);

      expect((await runJob(db, 'protrack-email-checks')).status).toBe('ok');
      expect(await names(origin!.id)).toEqual(['Origin Acoustics']);
      expect(await names(bh!.id)).toEqual(['B&H Photo']);
      expect(await names(manual.id)).toEqual(['UniFi']);
      expect(await names(cleared.id)).toEqual([]);
      resetProtrackApp();
      expect((await runJob(db, 'protrack-email-checks')).status).toBe('ok');
      expect(history).toHaveBeenCalledTimes(1);
    } finally {
      history.mockRestore();
    }
  });

  it('TRK-085: several emails for one order in a scan make one package with the most advanced status and the better name', async () => {
    const { admin } = await people();
    await connectGmail(admin);
    fakeGoogle([
      amazonConfirm('333-4444444-5555555', '1 Essentials item'),
      { id: 'amz-ship-2', from: 'Amazon.com <shipment-tracking@amazon.com>', subject: 'Shipped: "Sonos Sub Mini"', body: 'Order #333-4444444-5555555\nExpected Delivery Monday, December 21' + amazonLink('333-4444444-5555555') },
    ]);
    expect((await admin.post(T('/email/scan')).send({})).body.packagesFound).toBe(1);
    const [pkg] = await db.select().from(PT.packages).where(eq(PT.packages.trackingNumber, '333-4444444-5555555'));
    expect(pkg).toMatchObject({ status: 'in_transit', name: 'Sonos Sub Mini' });
    expect((await admin.get(T(`/packages/${pkg!.id}/events`))).body.map((e: PT.TrackingEvent) => e.description)).toEqual(['Order placed', 'Shipped']);
  });
});

// =================================================================================================================
describe('Audit log (TRK-107)', () => {
  it('shows actor, return direction and photo count at each action, and resolves historical generic bot entries without inventing evidence', async () => {
    const { admin, tech } = await people();
    const pkg = await newPackage(tech);
    const { id: userId } = (await tech.get(T('/auth/user'))).body;
    const mark = (isReturn: boolean) => tech.post(T(`/packages/${pkg.id}/return`)).send({ isReturn }).expect(200);
    await mark(true);
    await photoFor(tech, pkg.id);
    await mark(false);
    await db.insert(PT.auditLogs).values({ action: 'process', userId, entityType: 'package', entityId: pkg.id, details: 'MCP operation' });
    const get = async (query: string) => (await admin.get(T('/admin/audit-logs?' + query)).expect(200)).body;
    expect(await get('action=mark_return')).toMatchObject([{
      userName: 'Terry Tech', packageName: 'Sonos Amp', source: 'app', isReturn: true, photoCount: 0,
    }]);
    expect(await get('action=undo_return')).toMatchObject([{ source: 'app', isReturn: false, photoCount: 1 }]);
    expect(await get('action=mcp&search=Sonos')).toMatchObject([{
      packageName: 'Sonos Amp', source: 'mcp', details: 'Processed package', photoCount: null, isReturn: null,
    }]);
    await tech.delete(T(`/packages/${pkg.id}`)).expect(204);
    expect(await get('action=mark_return&search=Terry')).toMatchObject([{ packageName: pkg.trackingNumber }]);
  });


  it('admins filter by action group, user, dates and text; user names joined', async () => {
    const { admin, tech } = await people();
    const pkg = await newPackage(tech);
    await tech.patch(T(`/packages/${pkg.id}`)).send({ name: 'Amp' });
    const all = (await admin.get(T('/admin/audit-logs'))).body;
    expect(all.map((r: PT.AuditLog) => r.action)).toEqual(['rename', 'create']);
    expect(all[0]).toMatchObject({ userName: 'Terry Tech', userEmail: 'tech@example.com' });
    expect((await admin.get(T('/admin/audit-logs?action=create'))).body).toHaveLength(1);
    expect((await admin.get(T('/admin/audit-logs?search=Renamed'))).body).toHaveLength(1);
    expect((await admin.get(T(`/admin/audit-logs?userId=${all[0].userId}&startDate=2000-01-01&endDate=2100-01-01&limit=1`))).body).toHaveLength(1);
  });
});

// =================================================================================================================
describe('Projects ↔ ProTrack inside ProTech OS (TRK-108/109, PRJ-089…094)', () => {
  it('the private lookup answers only with the per-process key, filters by P.O. and lists label names', async () => {
    const { tech } = await people();
    const pkg = await newPackage(tech, { poNumber: 'Smith Theater' });
    await newPackage(tech, { poNumber: 'Jones' });
    const label = (await tech.post(T('/labels')).send({ name: 'ADI' })).body;
    await tech.post(T(`/packages/${pkg.id}/labels/${label.id}`));
    const base = await internalBase();
    expect((await realFetch(`${base}/api/external/packages`)).status).toBe(401);
    expect((await realFetch(`${base}/api/external/packages`, { headers: { 'X-API-Key': 'wrong' } })).status).toBe(401);
    const { apiKey } = await projectsTracker();
    const res = await realFetch(`${base}/api/external/packages?po=smith`, { headers: { 'X-API-Key': apiKey } });
    const body = await res.json();
    expect(body.total).toBe(1);
    expect(Object.keys(body.packages[0]).sort()).toEqual(['actualDelivery', 'carrier', 'createdAt', 'currentLocation', 'estimatedDelivery', 'id', 'isArchived', 'labels', 'lastUpdated', 'name', 'poNumber', 'processedLocation', 'status', 'trackingNumber']);
    expect(body.packages[0]).toMatchObject({ id: pkg.id, labels: ['ADI'], poNumber: 'Smith Theater' });
    // Anything but that one GET is refused on the private server.
    expect((await realFetch(`${base}/api/packages`, { headers: { 'X-API-Key': apiKey } })).status).toBe(401);
  });

  it('a Projects item picks up a ProTrack package’s status in-process when package sync is switched on', async () => {
    const { pm, tech } = await people();
    // Projects' own settings: the Package Tracker app on (as seeded on a first start) and package sync off by default.
    await db.insert(PJ.featureSettings).values({ id: 'package_tracker_app', enabled: true }).onConflictDoUpdate({ target: PJ.featureSettings.id, set: { enabled: true } });
    await db.insert(PJ.dropdownOptions).values(['Not Ordered', 'Ordered', 'In Transit', 'Staples', 'Locker'].map((value, n) => ({ type: 'status', value, sortOrder: n + 1 })));
    const project = (await pm.post('/api/projects/projects').send({ name: 'Smith Theater' })).body;
    const item = (await pm.post(`/api/projects/projects/${project.id}/items`).send({ itemName: 'Sonos Amp', lastUpdatedStatus1: 'Ordered' })).body;
    const pkg = await newPackage(tech, { poNumber: 'Smith Theater', name: 'Sonos Amp' });
    await db.update(PJ.items).set({ invoicePoNumber: pkg.trackingNumber, lastUpdatedStatus1: 'Ordered' }).where(eq(PJ.items.id, item.id));
    await db.update(PT.packages).set({ status: 'in_transit' }).where(eq(PT.packages.id, pkg.id));

    // Off by default: no sync.
    expect((await pm.post(`/api/projects/projects/${project.id}/sync-packages`).send({})).body).toMatchObject({ code: 'featureDisabled' });
    expect((await pm.patch('/api/projects/settings/package-sync').send({ enabled: true })).body).toEqual({ enabled: true });
    const synced = await pm.post(`/api/projects/projects/${project.id}/sync-packages`).send({});
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    expect(synced.body).toMatchObject({ synced: 1, matches: [{ itemId: item.id, packageStatus: 'in_transit', mappedStatus: 'In Transit', updated: true }] });
    const [after] = await db.select().from(PJ.items).where(eq(PJ.items.id, item.id));
    expect(after!.lastUpdatedStatus1).toBe('In Transit');
    // The same through the module call the 30-minute sweep job uses; idempotent.
    expect((await syncProjectPackages(project.id, 'test')).synced).toBe(0);
    expect(await db.select().from(PJ.packageItemLinks)).toMatchObject([
      { packageId: pkg.id, projectItemId: item.id, setBy: 'system:package-sync' },
    ]);
    expect((await runJob(db, 'projects-package-sync')).status).toBe('ok');
    await db.update(PT.packages).set({ poNumber: 'Reassigned PO' }).where(eq(PT.packages.id, pkg.id));
    expect((await syncProjectPackages(project.id, 'test')).matches).toEqual([]);
    await db.update(PT.packages).set({ poNumber: 'Smith Theater' }).where(eq(PT.packages.id, pkg.id));
    await pm.post('/api/projects/internal/package-item-links/unlink')
      .send({ packageId: pkg.id, projectItemId: item.id }).expect(200);
    expect((await syncProjectPackages(project.id, 'test')).matches).toEqual([]);
    expect(await db.select().from(PJ.packageItemLinks)).toEqual([]);
    // Never the Replit app, never any outside host.
    expect(outbound).toEqual([]);
  });
});

// =================================================================================================================
describe('Tools on the one ProTech OS MCP endpoint (TRK-110…114)', () => {
  async function call(token: string, name: string, args: Record<string, unknown> = {}) {
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: `protrack_${name}`, arguments: args } });
    const text = String(res.body.result?.content?.[0]?.text ?? res.body.error?.message ?? '');
    return { isError: res.body.result?.isError === true || !!res.body.error, text, json: (() => { try { return JSON.parse(text); } catch { return undefined; } })() };
  }
  async function list(token: string) {
    const res = await request(app).post('/mcp').set('Authorization', `Bearer ${token}`).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    return (res.body.result.tools as Array<{ name: string }>).map((t) => t.name).filter((n) => n.startsWith('protrack_'));
  }

  it('the app’s tool names under protrack_, minus user administration; scopes and levels apply', async () => {
    const { mint } = await botTokens('GrokBot', 'admin');
    const both = await mint(['protrack:read', 'protrack:write']);
    const names = await list(both);
    const recovery = 'protrack_reconcile_handoffs';
    const gallery = 'protrack_verify_gallery';
    expect(names.filter(n => n !== recovery)).toHaveLength(35);
    expect(names).toContain(gallery);
    expect(names.includes(recovery)).toBe(Date.now() < Date.parse('2027-01-03T00:00:00Z'));
    for (const n of ['get_app_overview', 'list_packages', 'process_package', 'archive_package', 'scan_email', 'reconcile_names', 'update_settings', 'list_audit_logs', 'get_connection_status']) expect(names).toContain(`protrack_${n}`);
    for (const n of ['list_users', 'update_user', 'set_user_role', 'delete_user']) expect(names).not.toContain(`protrack_${n}`);
    const read = await mint(['protrack:read']);
    expect((await list(read))).not.toContain('protrack_create_package');
    expect(await list(read)).not.toContain(recovery);
    expect(await list(read)).not.toContain(gallery);
    // A technician bot (ProTrack edit) cannot use the admin tools.
    const techBot = await botTokens('Remy', 'technician');
    const techToken = await techBot.mint(['protrack:read', 'protrack:write']);
    expect(await list(techToken)).not.toContain(recovery);
    expect(await list(techToken)).not.toContain(gallery);
    expect((await call(techToken, 'update_settings', { changes: { photoRequiredForProcessing: false } })).text).toContain('ProTrack manage');
  });

  it('returns only safe change metadata and limits optional note readback and team activity to managers', async () => {
    const { mint } = await botTokens('Operations', 'admin');
    const admin = await mint(['protrack:read', 'protrack:write']);
    const tech = await (await botTokens('Tech', 'technician')).mint(['protrack:read']);
    const { json: { id } } = await call(admin, 'create_package', { trackingNumber: '1ZACTIVITY00000001', carrier: 'ups', name: 'Amp' });
    const changes = { name: 'New speaker', deliveryLocation: 'On site', description: 'Leave at desk https://private.invalid' };
    expect((await call(admin, 'update_package', { id, changes })).isError).toBe(false);
    expect((await call(admin, 'get_package', { id })).json).not.toHaveProperty('technicianInstructions');
    expect((await call(tech, 'get_package', { id, includeInstructions: true })).isError).toBe(true);
    expect((await call(admin, 'get_package', { id, includeInstructions: true })).json.technicianInstructions).toBe('Leave at desk [URL omitted]');
    expect((await call(tech, 'list_audit_logs')).isError).toBe(true);
    const edits = await call(admin, 'list_audit_logs', { entityId: id, action: 'update' });
    expect(edits.json.items).toMatchObject([{
      operation: 'Updated package', changedFields: ['name', 'notes', 'delivery location'], source: 'mcp', photoCount: null,
    }]);
    expect(edits.text).not.toMatch(/New speaker|On site|Leave at desk|private.invalid|details|ipAddress/);
    await call(admin, 'set_package_return', { id, isReturn: true });
    const userId = edits.json.items[0].userId;
    const returns = await call(admin, 'list_audit_logs', { userId, action: 'mark_return' });
    expect(returns.json.items).toMatchObject([{
      operation: 'Marked as a return', entityId: id, userId, source: 'mcp', photoCount: 0, isReturn: true,
    }]);
  });

  it('discovers, marks, retries, reads back and reverses Package Track returns without touching delivery or Purchasing', async () => {
    const { bot, mint } = await botTokens('Returns editor', 'technician');
    const token = await mint(['protrack:read', 'protrack:write']);
    const read = await mint(['protrack:read']);
    const name = 'set_package_return';
    expect(await list(token)).toContain('protrack_' + name);
    expect(await list(read)).not.toContain('protrack_' + name);
    const [actor] = await db.insert(PT.users).values({ coreUserId: bot.id, email: bot.email, role: 'technician' }).returning();
    const [pkg] = await db.insert(PT.packages).values({
      userId: actor.id, name: 'Fixture amp', trackingNumber: 'TEST-AMP-1', carrier: 'ups', status: 'in_transit',
      photos: ['/objects/private-fixture'], emailSubject: 'private-fixture', amazonTrackingUrl: 'https://example.test/private-fixture',
    }).returning();
    const id = pkg.id;
    const mark = { id, isReturn: true };
    expect((await call(read, name, mark)).isError).toBe(true);
    for (const bad of [{ id }, { id, isReturn: 'false' }, { ...mark, status: 'delivered' }, { ...mark, id: '00000000-0000-4000-8000-000000000001' }]) {
      expect((await call(token, name, bad)).isError).toBe(true);
    }
    expect(await auditRows('update')).toHaveLength(0);
    expect((await call(read, 'list_packages')).json.items).toMatchObject([{ id, isReturn: false }]);
    const results = await Promise.all([call(token, name, mark), call(token, name, mark)]);
    for (const result of results) {
      expect(result.json).toMatchObject({ id, isReturn: true, status: 'in_transit', photoCount: 1 });
      expect(result.text).not.toContain('private-fixture');
    }
    expect(await storage.getActivePackages()).toHaveLength(0);
    expect((await call(read, 'list_packages')).json.items).toEqual([]);
    const returns = await call(read, 'list_packages', { isReturn: true, search: 'TEST-AMP' });
    expect(returns.json.items).toMatchObject([mark]);
    expect(returns.text).not.toContain('private-fixture');
    expect((await call(read, 'get_package', { id })).json).toMatchObject(mark);
    expect(await auditRows('update')).toMatchObject([{ userId: actor.id, entityId: id, details: '[photos=1] MCP: Marked as a return' }]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'tool.protrack_' + name))).toContainEqual(
      expect.objectContaining({ actorKind: 'bot', actorUserId: bot.id, module: 'protrack' }),
    );
    await request(app).post('/api/agent/tools/protrack_' + name).set('Authorization', 'Bearer ' + token)
      .send({ id, isReturn: false }).expect(200);
    expect((await call(read, 'list_packages', { isReturn: true })).json.items).toEqual([]);
    expect((await call(read, 'list_packages')).json.items).toMatchObject([{ id, isReturn: false }]);
    expect(await storage.getActivePackages()).toEqual([{ ...pkg, lastUpdated: expect.any(Date) }]);
    expect(await auditRows('update')).toHaveLength(2);
    await db.insert(userPermissionOverrides).values({ userId: bot.id, module: 'protrack', level: 'view' });
    expect(await list(token)).not.toContain('protrack_' + name);
    expect((await call(token, name, mark)).isError).toBe(true);
    expect((await storage.getPackage(id))?.isReturn).toBe(false);
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect(outbound).toEqual([]);
  });

  it('keeps shipping reviews private even from the connected mailbox owner’s own manager token', async () => {
    const { bot, mint } = await botTokens('Mailbox owner', 'admin');
    const token = await mint(['protrack:read', 'protrack:write']);
    const manager = await loggedIn(bot.email);
    await connectGmail(manager, bot.email);
    fakeGoogle([{ id: 'a01', from: 'UniFi <store@ui.com>', subject: 'Order US1234567 shipped',
      body: '<a href="https://store.ui.com/us/en/order/secret/status">View Order</a>' }]);
    await manager.post(T('/email/scan')).send({}).expect(200);
    const path = T('/email/review');
    const { items } = (await manager.get(path).expect(200)).body;
    expect(items).toHaveLength(1);
    const review = path + '/' + items[0].id;
    expect((await list(token)).filter(n => n.includes('review'))).toEqual([]);
    const auth = 'Bearer ' + token;
    await request(app).get(path).set('Authorization', auth).expect(403);
    await request(app).get(review + '/store').set('Authorization', auth).expect(403);
    await request(app).post(review).set('Authorization', auth).send({ dismiss: true }).expect(403);
    await request(app).post(review).set('Authorization', auth).send({ trackingNumber: 'TEST' }).expect(403);
    expect((await manager.get(path)).body.items).toEqual(items);
    await manager.post(review).send({ dismiss: true }).expect(200);
    await manager.post(review).send({ dismiss: true }).expect(409);
    expect((await manager.get(path)).body.items).toEqual([]);
    expect((await auditRows('update')).filter(row => row.entityType === 'shipping_review')).toMatchObject([
      { entityId: items[0].id, details: 'Dismissed shipping review' },
    ]);
    expect(outbound).toEqual([]);
  });

  it('GrokBot cannot recreate a permanently deleted number or assign it to another parcel', async () => {
    const { mint } = await botTokens('GrokBot', 'admin');
    const token = await mint(['protrack:read', 'protrack:write']);
    const input = { trackingNumber: '1ZMCP0000000000001', carrier: 'ups', name: 'Amp' };
    const { id } = (await call(token, 'create_package', input)).json;
    expect((await call(token, 'delete_package', { id, confirmId: id })).json.deleted).toBe(true);
    expect((await call(token, 'create_package', input)).isError).toBe(true);
    const second = (await call(token, 'create_package', { ...input, trackingNumber: '1ZMCP0000000000002' })).json;
    expect((await call(token, 'update_package', { id: second.id, changes: { trackingNumber: input.trackingNumber } })).isError).toBe(true);
    expect(await db.select().from(PT.packages)).toMatchObject([{ trackingNumber: '1ZMCP0000000000002' }]);
  });

  it('business guards: location, photo rule, restore first, confirmation ids, last required photo, scan cooldown', async () => {
    const { mint } = await botTokens('GrokBot', 'admin');
    const token = await mint(['protrack:read', 'protrack:write']);
    const made = await call(token, 'create_package', { trackingNumber: '1ZMCP0000000000001', carrier: 'ups', name: 'Amp', poNumber: 'Smith' });
    expect(made.isError).toBe(false);
    const id = made.json.id as string;
    expect(made.json).not.toHaveProperty('photos');
    expect((await call(token, 'process_package', { id, processedLocation: 'Locker' })).text).toContain('PHOTOS_REQUIRED');
    expect((await call(token, 'process_package', { id, processedLocation: '__custom' })).isError).toBe(true);
    expect((await call(token, 'archive_package', { id })).text).toContain('PHOTOS_REQUIRED');
    expect((await call(token, 'delete_package', { id, confirmId: '00000000-0000-4000-8000-000000000000' })).text).toContain('Confirmation must equal the record ID');
    // A photo from the app, then process; changing a processed package needs restore first.
    const [pkgRow] = await db.select().from(PT.packages).where(eq(PT.packages.id, id));
    await db.update(PT.packages).set({ photos: ['/objects/uploads/00000000-0000-4000-8000-000000000001'] }).where(eq(PT.packages.id, pkgRow!.id));
    expect((await call(token, 'process_package', { id, processedLocation: 'Locker' })).json).toMatchObject({ status: 'processed', processedLocation: 'Locker', photoCount: 1 });
    expect((await call(token, 'set_package_status', { id, status: 'in_transit' })).text).toContain('restore_package');
    const refs = (await call(token, 'list_package_photos', { id })).json.items;
    expect((await call(token, 'delete_package_photo', { id, photoReference: refs[0].photoReference, confirmId: id })).text).toContain('PHOTOS_REQUIRED');
    expect((await call(token, 'restore_package', { id })).json.status).toBe('delivered');
    // Audit metadata carries no free text.
    expect((await auditRows('process'))[0]!.details).toBe('[photos=1] MCP: Processed package');
    // scan_email: needs Gmail; then a 5-minute cooldown.
    expect((await call(token, 'scan_email')).text).toContain('Connect Gmail in Settings first');
    googleOn();
    const me = await ptUser('bot-1@example.com').catch(() => undefined);
    const bot = me ?? (await db.select().from(PT.users)).find((u) => u.email?.startsWith('bot-'))!;
    await db.update(PT.users).set({ gmailAccessToken: sealToken('a'), gmailRefreshToken: sealToken('r'), emailScanEnabled: true }).where(eq(PT.users.id, bot.id));
    expect((await call(token, 'scan_email')).json).toMatchObject({ accepted: true, completed: false });
    expect((await call(token, 'scan_email')).text).toContain('cooldown');
    expect((await db.select().from(PT.scanState).where(eq(PT.scanState.userId, bot.id)))[0]!.requestedAt).toBeTruthy();
  });

  it('finds split shipments by exact purchase order with the processed screen’s partial search and separate returns', async () => {
    const { bot, mint } = await botTokens('Receiving', 'technician');
    const token = await mint(['protrack:read']);
    const [actor] = await db.insert(PT.users).values({ coreUserId: bot.id, email: bot.email, role: 'technician' }).returning();
    const rows = await db.insert(PT.packages).values(
      ['  PO-%_78  ', 'po-%_78', 'PO-%_781', 'PO-99978', null, 'Po-%_78'].map((poNumber, index) => ({
        userId: actor.id, name: index === 4 ? 'PO-%_78' : 'Supplier', trackingNumber: 'TEST-SHIP-' + index,
        poNumber, isReturn: index === 5, isArchived: index === 1, carrier: 'fedex' as const,
        status: index === 1 ? 'delivered' as const : 'processed' as const, photos: ['/objects/private-fixture'],
        emailSubject: 'private-fixture', amazonTrackingUrl: 'https://example.test/private-fixture',
      })),
    ).returning();
    const ids = async (args: Record<string, unknown>) => {
      const res = await call(token, 'list_packages', args);
      expect(res.isError, res.text).toBe(false);
      expect(res.text).not.toContain('private-fixture');
      return res.json.items.map((item: { id: string }) => item.id).sort();
    };
    const filter = { poNumber: '  po-%_78 ' };
    expect(await ids(filter)).toEqual([rows[0].id, rows[1].id].sort());
    expect(await ids({ ...filter, archived: false })).toEqual([rows[0].id]);
    expect(await ids({ ...filter, status: 'delivered' })).toEqual([rows[1].id]);
    expect(await ids({ ...filter, isReturn: true })).toEqual([rows[5].id]);
    expect(await ids({ ...filter, search: 'Ship-1' })).toEqual([rows[1].id]);
    expect(await ids({ poNumber: 'po-%' })).toEqual([]);
    expect((await call(token, 'list_packages', { poNumber: '  ' })).isError).toBe(true);
    const first = await ids({ ...filter, limit: 1 });
    expect([...first, ...await ids({ ...filter, limit: 1, offset: 1 })].sort()).toEqual(await ids(filter));
    for (const search of ['fedEX', '781']) {
      const screen = await storage.getProcessedPackagesPage({ search, limit: 20, offset: 0 });
      expect(screen.total).toBe(search === '781' ? 1 : 4);
      expect(await ids({ search, status: 'processed' })).toEqual(screen.packages.map(p => p.id).sort());
    }
  });

  it('outputs are redacted (TRK-113) and read tools page', async () => {
    const { mint } = await botTokens('GrokBot', 'admin');
    const token = await mint(['protrack:read', 'protrack:write']);
    await call(token, 'create_package', { trackingNumber: '1ZMCP0000000000002', carrier: 'ups', name: 'See https://example.com/x password: hunter2', poNumber: 'Smith' });
    const listed = (await call(token, 'list_packages', { limit: 1 })).json;
    expect(listed.items[0].name).toBe('See [URL omitted] [REDACTED]');
    expect(listed.nextOffset).toBe(1); // as in the app: a full page always offers a next offset
    expect((await call(token, 'get_settings')).json.app).toHaveProperty('photoRequiredForProcessing', true);
    expect((await call(token, 'get_connection_status')).json).toMatchObject({ gmailConnected: false, liveConnectionVerified: false });
  });
});
