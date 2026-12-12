// Projects (the Replit "ProTech Projects" materials checklist) inside ProTech OS: one test per feature in
// docs/features/projects.md that no ported test already asserted (see "Feature → test map" there).
// Everything runs through ProTech OS (the bridge at /api/projects, ProTech OS sign-in and roles) on the test
// database. Outside services are never called: fetch is replaced for the whole file and only answers
// D-Tools (fixtures), a fake OpenAI host and 127.0.0.1 (the Inventory module's private receiver); any
// other host throws. Google Calendar is not connected in ProTech OS, so it is never reached either.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { users } from '@shared/schema';
import * as S from '@shared/schema/projects';
import { folders as invFolders, items as invItems, locations as invLocations } from '@shared/schema/inventory';
import { resetProjectsApp } from '../../server/projects';
import { setFeatureRequested } from '../../server/projects/feature-settings';
import { clearProductLibraryCache } from '../../server/projects/dtools';
import { runDToolsImport, DTOOLS_IMPORT_SETTINGS_ID } from '../../server/projects/dtools-import';
import { autoMatchManualsForItems } from '../../server/projects/manual-matching';
import { parseClientInfoFromText } from '../../server/projects/googleCalendar';
import { objectStorageClient } from '../../server/projects/replit_integrations/object_storage';
import { listJobs, runJob } from '../../server/platform/jobs';
import { resetInventoryApp } from '../../server/inventory';
import { runProjectsInventorySync } from '../../server/inventory/projects-link';
import { aggregateDeviceSummaries, filterDeviceSummaries } from '@/pages/projects-app/lib/device-summary';
import { sortStatusOptionsForDisplay } from '@/pages/projects-app/lib/dropdown-options';
import { projectPaths, projectSlug } from '@/pages/projects-app/lib/project-urls';

type Agent = Awaited<ReturnType<typeof loggedIn>>;
const P = (p: string) => `/api/projects${p}`;
const bucket = objectStorageClient.bucket('protech-os');
const stored = async (key: string) => (await bucket.file(key).exists())[0];
const PDF = Buffer.from('%PDF-1.4\n% Projects feature test\n');

// ---- Outbound requests: fixtures only -------------------------------------------------------------------
const realFetch = globalThis.fetch;
const outbound: string[] = [];
type DToolsFixture = { list: any[]; details: Record<string, any> };
let dtoolsFixture: DToolsFixture = { list: [], details: {} };
let aiAnswer: (prompt: { system: string; user: string }) => string | Promise<string> = () => {
  throw new Error('no fake AI answer set');
};
let aiCalls: Array<{ model: string; system: string; user: string }> = [];

function aiResponse(content: string) {
  return new Response(JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion', created: 0, model: 'gpt-4o',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop', logprobs: null }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

const dtoolsProject = (id: string, extra: Record<string, unknown> = {}) => ({
  id, clientId: `client-${id}`, clientName: 'Fixture Client', clientNumber: 'C-1', name: `Job ${id}`, number: `P-${id}`,
  systemState: 'Open', stageGroup: 'In Progress', stage: 'Ordering', priority: 'Normal', price: 100, projectManager: 'Manager',
  completedDate: null, createdDate: '2026-03-04T10:00:00.000Z', modifiedDate: '2026-03-04T10:00:00.000Z', isArchived: false, ...extra,
});
const dtoolsItem = (id: number, extra: Record<string, unknown> = {}) => ({
  id, catalogId: null, type: 'Equipment', name: `Item ${id}`, brand: null, model: null, partNumber: null, shortDescription: null,
  description: null, category: null, quantity: 1, msrp: null, unitCost: 10, unitPrice: null, discount: 0, supplier: null,
  locationId: null, systemId: null, isClientSupplied: false, orderStatus: null, installStatus: null, parentId: null, packageId: null, ...extra,
});
const dtoolsDetail = (project: any, extra: Record<string, unknown> = {}) => ({
  ...project, scopeOfWork: null, siteAddress: null, billingAddress: null, systems: [], locations: [], items: [], ...extra,
});

beforeAll(() => {
  process.env.AI_INTEGRATIONS_OPENAI_API_KEY = 'test-only-key';
  process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = 'http://fake-openai.test/v1';
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return realFetch(input, init);
    outbound.push(`${url.hostname}${url.pathname}`);
    if (url.hostname === 'dtcloudapi.d-tools.cloud') {
      if (url.pathname.endsWith('/Projects/GetProjects')) {
        return new Response(JSON.stringify({ projects: dtoolsFixture.list, totalProjects: dtoolsFixture.list.length }), { status: 200 });
      }
      if (url.pathname.endsWith('/Projects/GetProject')) {
        const detail = dtoolsFixture.details[url.searchParams.get('id') ?? ''];
        return detail ? new Response(JSON.stringify(detail), { status: 200 }) : new Response('not found', { status: 404 });
      }
      return new Response('not found', { status: 404 }); // change orders: none
    }
    if (url.hostname === 'fake-openai.test' && url.pathname.endsWith('/chat/completions')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const call = { model: body.model, system: body.messages?.[0]?.content ?? '', user: body.messages?.[1]?.content ?? '' };
      aiCalls.push(call);
      return aiResponse(await aiAnswer(call));
    }
    throw new Error(`Test refused an outbound request to ${url.hostname}`);
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  delete process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  delete process.env.DTOOLS_API_KEY;
  for (const dir of ['uploads/manuals', 'uploads/project-documents', 'uploads']) await fsp.rmdir(path.resolve(dir)).catch(() => undefined);
});

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  outbound.length = 0;
  aiCalls = [];
  dtoolsFixture = { list: [], details: {} };
  delete process.env.DTOOLS_API_KEY;
  clearProductLibraryCache();
});

afterEach(() => {
  // Only the D-Tools fixture and the fake AI host may ever be reached.
  expect(outbound.filter((h) => !h.startsWith('dtcloudapi.d-tools.cloud/') && !h.startsWith('fake-openai.test/'))).toEqual([]);
});

/** Admin, a Project Manager (Projects manage = the app's admin), a Virtual Assistant (view) and a technician given Projects edit (= the app's manager). */
async function people() {
  await createUser({ email: 'admin@example.com', role: 'admin', name: 'Ada Admin' });
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat Manager' });
  await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val Viewer' });
  const editor = await createUser({ email: 'ed@example.com', role: 'technician', name: 'Eddie Editor' });
  const admin = await loggedIn('admin@example.com');
  const override = await admin.put(`/api/admin/users/${editor.id}/overrides`).send({ projects: 'edit' });
  expect(override.status, JSON.stringify(override.body)).toBeLessThan(300);
  return { admin, pm: await loggedIn('pm@example.com'), va: await loggedIn('va@example.com'), ed: await loggedIn('ed@example.com'), editor };
}

async function newProject(a: Agent, body: Record<string, unknown> = {}) {
  const res = await a.post(P('/projects')).send({ name: `Job ${randomUUID().slice(0, 8)}`, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as S.Project;
}

async function newItem(a: Agent, projectId: string, body: Record<string, unknown>) {
  const res = await a.post(P(`/projects/${projectId}/items`)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as S.Item;
}

async function itemRow(id: string) {
  return (await db.select().from(S.items).where(eq(S.items.id, id)))[0]!;
}

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await read();
    if (done(v) || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
}

const checklistJson = (sections: Array<{ title: string; why: string; whyInferred?: boolean; tasks: string[] }>) =>
  JSON.stringify({ sections: sections.map((s) => ({ ...s, tasks: s.tasks.map((text) => ({ text })) })) });

// ============================================================================================================
describe('Accounts and access (changed: ProTech OS sign-in and roles)', () => {
  it("PRJ-001–004: the app's own sign-up, login, logout and password routes are gone; /auth/user is the signed-in ProTech OS person", async () => {
    const { pm } = await people();
    expect((await request(app).get(P('/auth/user'))).status).toBe(401);
    for (const route of ['/auth/register', '/auth/login', '/auth/logout', '/auth/change-password']) {
      const res = await pm.post(P(route)).send({ email: 'x@example.com', password: 'whatever1', currentPassword: 'a', newPassword: 'b' });
      expect(res.status, route).toBe(404);
    }
    const me = await pm.get(P('/auth/user'));
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: 'pm@example.com', firstName: 'Pat', lastName: 'Manager', role: 'admin', status: 'active' });
    expect(JSON.stringify(me.body)).not.toMatch(/password|hash/i);
  });

  it('PRJ-005: Projects manage = the app’s admin, edit = manager, view = read only, checked on the server', async () => {
    const { pm, va, ed } = await people();
    expect((await ed.get(P('/auth/user'))).body.role).toBe('manager');
    expect((await va.get(P('/auth/user'))).body.role).toBe('user');

    const editable = await newProject(ed, { name: 'Editor job' });
    // Admin only in the app: settings writes, audit, D-Tools.
    expect((await ed.patch(P('/settings/features')).send({ id: 'exports', enabled: false })).status).toBe(403);
    expect((await ed.get(P('/admin/audit'))).status).toBe(403);
    expect((await ed.get(P('/dtools/status'))).status).toBe(403);
    expect((await ed.patch(P('/dropdown-options/none')).send({ color: 'red' })).status).toBe(403);
    expect((await pm.patch(P('/settings/features')).send({ id: 'exports', enabled: true })).status).toBe(200);
    expect((await pm.get(P('/admin/audit'))).status).toBe(200);
    // Admin/Manager: delete project, imports.
    const csv = await ed.post(P('/import/csv')).attach('file', Buffer.from('Item Name,Quantity\nAmp,1\n'), 'Editor import.csv');
    expect(csv.status, JSON.stringify(csv.body)).toBe(200);
    expect((await ed.delete(P(`/projects/${editable.id}`))).status).toBe(204);
    // View: reads only; every write is refused before the app sees it.
    const readable = await newProject(pm, { name: 'Viewer can read' });
    expect((await va.get(P(`/projects/${readable.id}`))).status).toBe(200);
    expect((await va.get(P(`/projects/${readable.id}/items`))).status).toBe(200);
    expect((await va.patch(P(`/projects/${readable.id}`)).send({ notes: 'x' })).status).toBe(403);
    expect((await va.post(P(`/projects/${readable.id}/items`)).send({ itemName: 'x' })).status).toBe(403);
    expect((await va.delete(P(`/projects/${readable.id}`))).status).toBe(403);
    expect((await va.post(P('/dropdown-options')).send({ type: 'vendor', value: 'X' })).status).toBe(403);
  });

  it('PRJ-006: a person switched off in ProTech OS is cut off on their next Projects request', async () => {
    const { pm } = await people();
    expect((await pm.get(P('/projects'))).status).toBe(200);
    await db.update(users).set({ isActive: false }).where(eq(users.email, 'pm@example.com'));
    expect((await pm.get(P('/projects'))).status).toBe(401);
  });
});

describe('Admin audit log', () => {
  it('PRJ-008: feature switches, package sync, D-Tools auto-import and scope refreshes are audited; only the app admin reads the log', async () => {
    const { pm, va, ed } = await people();
    expect((await pm.patch(P('/settings/features')).send({ id: 'exports', enabled: false })).status).toBe(200);
    expect((await pm.patch(P('/settings/package-sync')).send({ enabled: true })).status).toBe(200); // off by default
    expect((await pm.patch(P('/admin/dtools/import/settings')).send({ enabled: false })).status).toBe(200);
    // Scope refresh from D-Tools (fixture) through the real route and storage.
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const [linked] = await db.insert(S.projects).values({ name: 'Linked job', dtoolsProjectId: 'dt-audit', scopeOfWork: 'Old', status: 'Active' }).returning();
    dtoolsFixture.details['dt-audit'] = dtoolsDetail(dtoolsProject('dt-audit'), { scopeOfWork: '<h2>Network</h2><ul><li>Mount AP</li></ul>' });
    const refreshed = await pm.post(P(`/projects/${linked!.id}/refresh-scope-from-dtools`)).send({});
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(refreshed.body).toMatchObject({ changed: true, oldLength: 3 });
    expect((await pm.get(P(`/projects/${linked!.id}`))).body.scopeOfWork).toBe('Network\n\n- Mount AP');

    const log = await pm.get(P('/admin/audit'));
    expect(log.status).toBe(200);
    const rows = log.body as Array<{ action: string; actorName: string; details: string }>;
    expect(rows.map((r) => r.action).sort()).toEqual(['feature_toggle', 'feature_toggle', 'feature_toggle', 'scope_refresh_dtools']);
    expect(rows.every((r) => r.actorName === 'Pat Manager')).toBe(true);
    expect(rows.map((r) => r.details)).toEqual(expect.arrayContaining([
      "Changed feature 'exports' from 'true' to 'false'",
      "Changed feature 'package_sync' from 'false' to 'true'",
      "Changed feature 'dtools_auto_import' from 'true' to 'false'",
      expect.stringMatching(/^Project 'Linked job' .*scope refreshed from D-Tools \(3 -> \d+ characters\)$/),
    ]));
    expect((await va.get(P('/admin/audit'))).status).toBe(403);
    expect((await ed.get(P('/admin/audit'))).status).toBe(403);
  });
});

// ============================================================================================================
describe('Projects', () => {
  it('PRJ-009: the list is newest-updated first with live counts that skip Returned and dropped rows', async () => {
    const { pm } = await people();
    const a = await newProject(pm, { name: 'Counts A' });
    await newItem(pm, a.id, { itemName: 'Staged Amp', qtyRequired: 2, costPerUnit: '10', inBinReady: 'Yes', installed: 'Yes' });
    await newItem(pm, a.id, { itemName: 'Unstaged Cable', qtyRequired: 1, costPerUnit: '5', inBinReady: 'No' });
    await newItem(pm, a.id, { itemName: 'Couriered TV', qtyRequired: 1, costPerUnit: '100', lastUpdatedStatus1: 'Couriered', inBinReady: 'N/A' });
    await newItem(pm, a.id, { itemName: 'Returned Mount', qtyRequired: 1, costPerUnit: '50', lastUpdatedStatus1: 'Returned', inBinReady: 'No' });
    await newItem(pm, a.id, { itemName: 'Dropped Line', qtyRequired: 0, costPerUnit: '70', lastUpdatedStatus1: 'Not Ordered' });
    await db.update(S.items).set({ testedProvisioned: 'Yes' }).where(eq(S.items.itemName, 'Staged Amp'));
    await new Promise((r) => setTimeout(r, 20));
    const b = await newProject(pm, { name: 'Counts B' });

    let list = (await pm.get(P('/projects'))).body as S.ProjectWithStats[];
    expect(list.map((p) => p.name)).toEqual(['Counts B', 'Counts A']);
    expect(list.find((p) => p.id === a.id)).toMatchObject({
      totalItems: 3, missingItems: 1, unaccountedItems: 1, readyItems: 1, installedItems: 1, testedItems: 1,
      totalCost: 125, percentReady: 33, percentComplete: 33,
    });
    expect(list.find((p) => p.id === b.id)).toMatchObject({ totalItems: 0, totalCost: 0, percentReady: 0, percentComplete: 0 });
    await pm.patch(P(`/projects/${a.id}`)).send({ notes: 'touched' });
    list = (await pm.get(P('/projects'))).body;
    expect(list.map((p) => p.name)).toEqual(['Counts A', 'Counts B']);
    // The single-project read carries the same counts.
    expect((await pm.get(P(`/projects/${a.id}`))).body).toMatchObject({ totalItems: 3, totalCost: 125 });
  });

  it('PRJ-012: create blank or from the template (five hidden placeholder rows); REST also takes contact, CompanyCam, scope and WiFi', async () => {
    const { pm } = await people();
    expect((await pm.post(P('/projects')).send({ name: '' })).status).toBe(400);
    const blank = await newProject(pm, { name: 'Blank job', clientName: 'Jordan', siteAddress: '1 Oak Lane', projectDate: '2026-12-01', notes: 'n' });
    expect(blank).toMatchObject({ name: 'Blank job', clientName: 'Jordan', siteAddress: '1 Oak Lane', projectDate: '2026-12-01', notes: 'n', status: 'Active' });
    expect((await pm.get(P(`/projects/${blank.id}/items`))).body).toEqual([]);

    const templated = await newProject(pm, {
      name: 'Template job', fromTemplate: true, clientPhone: '555-0100', clientEmail: 'c@example.invalid',
      companyCamUrl: 'https://app.companycam.com/projects/1', scopeOfWork: 'Mount TV', wifiCurrentName: 'Home-Net',
    });
    expect(templated).toMatchObject({ clientPhone: '555-0100', clientEmail: 'c@example.invalid', companyCamUrl: 'https://app.companycam.com/projects/1', scopeOfWork: 'Mount TV', wifiCurrentName: 'Home-Net' });
    const rows = (await pm.get(P(`/projects/${templated.id}/items`))).body as S.Item[];
    expect(rows.map((i) => i.itemName).sort()).toEqual([
      '[Add audio & video items]', '[Add lighting items]', '[Add network items]', '[Add other sundries items]', '[Add security items]',
    ]);
    expect(rows.every((i) => i.qtyRequired === 0 && i.itemType === 'Equipment')).toBe(true);
    expect((await pm.get(P(`/projects/${templated.id}`))).body.totalItems).toBe(0);
  });

  it('PRJ-015: project status is one of Active, Complete, On Hold, Archived', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    for (const status of ['Complete', 'On Hold', 'Archived', 'Active']) {
      const res = await pm.patch(P(`/projects/${job.id}`)).send({ status });
      expect(res.status, status).toBe(200);
      expect(res.body.status).toBe(status);
    }
    expect((await pm.patch(P(`/projects/${job.id}`)).send({ status: 'Completed' })).status).toBe(400);
  });

  it('PRJ-016: duplicate copies name, date, notes, scope, client, address and every item; not phone, email, CompanyCam, WiFi, D-Tools link or Inventory note', async () => {
    const { pm } = await people();
    const original = await newProject(pm, {
      name: 'Smith Residence', clientName: 'Jordan Smith', clientPhone: '555-0101', clientEmail: 'j@example.invalid', siteAddress: '12 Oak Lane',
      notes: 'Gate code 1234', scopeOfWork: 'Wire the den', projectDate: '2026-11-01', companyCamUrl: 'https://app.companycam.com/projects/9',
      wifiCurrentName: 'Smith-Net', wifiCurrentPassword: 'TEST-PW-1',
    });
    await pm.patch(P(`/projects/${original.id}`)).send({ status: 'Complete' });
    await db.update(S.projects).set({ dtoolsProjectId: 'dt-dup' }).where(eq(S.projects.id, original.id));
    const amp = await newItem(pm, original.id, { itemName: 'Sonos Amp', qtyRequired: 2, costPerUnit: '500', system: 'Audio & Video', location: 'Den', vendor: 'SnapAV', lastUpdatedStatus1: 'Ordered', comments: 'PO 77' });
    await db.update(S.items).set({ inventoryReservedNote: 'Available' }).where(eq(S.items.id, amp.id));

    const copy = await pm.post(P(`/projects/${original.id}/duplicate`)).send({ newName: 'Smith Residence (Copy)' });
    expect(copy.status).toBe(201);
    const read = (await pm.get(P(`/projects/${copy.body.id}`))).body;
    expect(read).toMatchObject({
      name: 'Smith Residence (Copy)', clientName: 'Jordan Smith', siteAddress: '12 Oak Lane', notes: 'Gate code 1234', scopeOfWork: 'Wire the den',
      projectDate: '2026-11-01', status: 'Active', clientPhone: null, clientEmail: null, companyCamUrl: null, wifiCurrentName: null,
      wifiCurrentPassword: null, dtoolsProjectId: null,
    });
    const copied = (await pm.get(P(`/projects/${copy.body.id}/items`))).body as S.Item[];
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ itemName: 'Sonos Amp', qtyRequired: 2, system: 'Audio & Video', location: 'Den', vendor: 'SnapAV', lastUpdatedStatus1: 'Ordered', comments: 'PO 77', inventoryReservedNote: null });
    expect(Number(copied[0]!.extendedCost)).toBe(1000);
    expect(copied[0]!.id).not.toBe(amp.id);
    const defaultName = await pm.post(P(`/projects/${original.id}/duplicate`)).send({});
    expect(defaultName.body.name).toBe('Copy of Project');
    expect((await pm.post(P('/projects/missing/duplicate')).send({})).status).toBe(404);
  });

  it('PRJ-017: delete removes the document files first, then the project with its items and documents; view-only people cannot delete', async () => {
    const { pm, va, ed } = await people();
    const job = await newProject(pm);
    await newItem(pm, job.id, { itemName: 'Amp' });
    const doc = await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Floor Plan').attach('file', PDF, 'plan.pdf');
    expect(doc.status, JSON.stringify(doc.body)).toBe(201);
    expect(await stored(doc.body.storageKey)).toBe(true);
    expect((await va.delete(P(`/projects/${job.id}`))).status).toBe(403);
    expect((await ed.delete(P(`/projects/${job.id}`))).status).toBe(204);
    expect(await stored(doc.body.storageKey)).toBe(false);
    expect(await db.select().from(S.projects)).toEqual([]);
    expect(await db.select().from(S.items)).toEqual([]);
    expect(await db.select().from(S.projectDocuments)).toEqual([]);
  });

  it('PRJ-013: project links use name slugs; duplicate names get the id; an id never collides with a slug', () => {
    expect(projectSlug('Smith Residence – Café Den')).toBe('smith-residence-cafe-den');
    expect(projectSlug('!!!')).toBe('project');
    const paths = projectPaths([
      { id: 'b2', name: 'Theater' }, { id: 'a1', name: 'Smith Residence' }, { id: 'c3', name: 'Smith residence' }, { id: 'd4', name: 'b2' },
    ]);
    expect(paths.get('b2')).toBe('/projects/theater');
    expect(paths.get('a1')).toBe('/projects/smith-residence-a1');
    expect(paths.get('c3')).toBe('/projects/smith-residence-c3');
    expect(paths.get('d4')).toBe('/projects/b2-d4');
  });
});

describe('Google Calendar (changed: not connected in ProTech OS)', () => {
  it('PRJ-022: "Get Client Info from Calendar" never calls Google and changes no contact field', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { clientName: 'Jordan Smith', clientPhone: '555-0101' });
    const res = await pm.post(P(`/projects/${job.id}/sync-calendar`)).send({});
    expect(res.status).toBe(503);
    const after = (await pm.get(P(`/projects/${job.id}`))).body;
    expect(after).toMatchObject({ clientPhone: '555-0101', clientEmail: null, siteAddress: null });
    expect(after.calendarLastSyncAt).toBeNull(); // no check happened, so none is recorded
    // The parsing rules are kept for when Google Calendar is connected: URL-like locations are never addresses.
    expect(parseClientInfoFromText('Call (610) 555-0101 or jordan@example.invalid\n12 Oak Lane, Bryn Mawr', 'https://zoom.us/j/1')).toEqual({
      email: 'jordan@example.invalid', phone: '(610) 555-0101', address: '12 Oak Lane, Bryn Mawr',
    });
    expect(parseClientInfoFromText('No details', 'meet.google.com/abc-defg')).toEqual({});
    expect(parseClientInfoFromText('Address: 4 Beach Ave', 'ignored')).toEqual({ address: '4 Beach Ave' });
  });

  // Was a port bug (fixed): googleCalendar.ts says the lookup "reports that clearly instead of calling Google", but
  // findClientInfoInCalendar() swallows the "not connected" error in its per-calendar try/catch, so the route
  // answers 200 { found: false, "No calendar event with client details found…" } and the page shows "No match
  // found" — as if the calendar had been searched.
  it('PRJ-022: says Google Calendar is not connected instead of "no match found"', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { clientName: 'Jordan Smith' });
    const res = await pm.post(P(`/projects/${job.id}/sync-calendar`)).send({});
    expect(JSON.stringify(res.body)).toMatch(/not connected/i);
  });

  it('PRJ-023: a CSV import still succeeds and leaves contact fields empty (no calendar lookup reaches Google)', async () => {
    const { pm } = await people();
    const res = await pm.post(P('/import/csv')).attach('file', Buffer.from('Item Name,Quantity\nAmp,1\n'), 'Calendar Client.csv');
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200)); // the lookup runs in the background
    const [job] = await db.select().from(S.projects);
    expect(job).toMatchObject({ name: 'Calendar Client', clientPhone: null, clientEmail: null, siteAddress: null });
  });
});

// ============================================================================================================
describe('Technician checklist (fake OpenAI)', () => {
  const SCOPE = 'Network\n- Mount the access point in the hall\n\nTV\n- Mount the 75" TV in the den';

  it('PRJ-029: gpt-4o turns the scope into validated sections; inferred reasons are prefixed "Inferred:"; invalid output is refused', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    aiAnswer = () => checklistJson([
      { title: 'Network', why: 'The scope lists an access point.', tasks: ['Mount the access point in the hall'] },
      { title: 'TV', why: 'TV must be secure on the wall.', whyInferred: true, tasks: ['Mount the 75" TV in the den', 'Check the mount is level'] },
    ]);
    const res = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0]!.model).toBe('gpt-4o');
    expect(aiCalls[0]!.system).toMatch(/Do not invent equipment models/);
    expect(aiCalls[0]!.user).toContain(SCOPE);
    expect(res.body.checklist.status).toBe('draft');
    expect(res.body.checklist.sections).toEqual([
      { id: 'section-1', title: 'Network', why: 'The scope lists an access point.', whyInferred: false, tasks: [{ id: 'task-0-1', text: 'Mount the access point in the hall', completed: false }] },
      { id: 'section-2', title: 'TV', why: 'Inferred: TV must be secure on the wall.', whyInferred: true, tasks: [
        { id: 'task-1-1', text: 'Mount the 75" TV in the den', completed: false }, { id: 'task-1-2', text: 'Check the mount is level', completed: false },
      ] },
    ]);

    // More than 30 sections is refused and recorded as a failed row (no sections saved).
    const other = await newProject(pm, { scopeOfWork: SCOPE });
    aiAnswer = () => checklistJson(Array.from({ length: 31 }, (_, i) => ({ title: `S${i}`, why: 'w', tasks: ['t'] })));
    const bad = await pm.post(P(`/projects/${other.id}/technician-checklist/generate`)).send({});
    expect(bad.status).toBe(502);
    expect(bad.body.checklist.checklist).toMatchObject({ status: 'failed', generationError: 'AI returned an invalid technician checklist', sections: [] });
    const empty = await newProject(pm);
    expect((await pm.post(P(`/projects/${empty.id}/technician-checklist/generate`)).send({})).status).toBe(400);
  });

  it('PRJ-030: generation happens once: a second open, a live pending lease and a failed row never call the AI again; an expired lease can be retried', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    expect((await pm.get(P(`/projects/${job.id}/technician-checklist`))).body).toMatchObject({ checklist: null, needsGeneration: true });
    aiAnswer = () => checklistJson([{ title: 'Network', why: 'w', tasks: ['t'] }]);
    const first = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({ force: false });
    expect(first.body.checklist.status).toBe('draft');
    const again = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({ force: false });
    expect(again.body.checklist.id).toBe(first.body.checklist.id);
    expect(aiCalls).toHaveLength(1);

    // A pending row inside its 10-minute lease blocks a second run, even with force.
    const pending = await newProject(pm, { scopeOfWork: SCOPE });
    await db.insert(S.technicianChecklists).values({ projectId: pending.id, sections: [], sourceScope: SCOPE, sourceHash: 'x', status: 'pending', generationVersion: 'v1' });
    const blocked = await pm.post(P(`/projects/${pending.id}/technician-checklist/generate`)).send({ force: true });
    expect(blocked.body).toMatchObject({ checklist: { status: 'pending' }, pendingExpired: false });
    expect(aiCalls).toHaveLength(1);
    // After the lease the page offers Retry (force) and it runs.
    await db.update(S.technicianChecklists).set({ updatedAt: new Date(Date.now() - 11 * 60 * 1000) }).where(eq(S.technicianChecklists.projectId, pending.id));
    expect((await pm.get(P(`/projects/${pending.id}/technician-checklist`))).body.pendingExpired).toBe(true);
    const retried = await pm.post(P(`/projects/${pending.id}/technician-checklist/generate`)).send({ force: true });
    expect(retried.body.checklist.status).toBe('draft');
    expect(aiCalls).toHaveLength(2);

    // A failed row is not retried automatically.
    const failed = await newProject(pm, { scopeOfWork: SCOPE });
    await db.insert(S.technicianChecklists).values({ projectId: failed.id, sections: [], sourceScope: SCOPE, sourceHash: 'x', status: 'failed', generationError: 'timeout' });
    const lazy = await pm.post(P(`/projects/${failed.id}/technician-checklist/generate`)).send({ force: false });
    expect(lazy.body.checklist).toMatchObject({ status: 'failed', generationError: 'timeout' });
    expect(aiCalls).toHaveLength(2);
  });

  // Was a bug in the Replit app too; fixed on Ben's go-ahead (Dec 9): routes.ts:613 returns the existing row whenever it is not an expired
  // pending row — `if (existing && (!parsed.data.force || !pendingExpired))` — so force=true (sent by
  // "Regenerate" and by "Retry generation" after a failure) never replaces a draft or a failed checklist.
  it('PRJ-030: Regenerate / Retry (force) replaces a draft or failed checklist after confirmation', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    await db.insert(S.technicianChecklists).values({ projectId: job.id, sections: [], sourceScope: SCOPE, sourceHash: 'x', status: 'failed', generationError: 'timeout' });
    aiAnswer = () => checklistJson([{ title: 'Network', why: 'w', tasks: ['t'] }]);
    const res = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({ force: true });
    expect(aiCalls).toHaveLength(1);
    expect(res.body.checklist.status).toBe('draft');
  });

  it('PRJ-031: a result is discarded, and the row marked failed, when the scope changed during generation', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    aiAnswer = async () => {
      await db.update(S.projects).set({ scopeOfWork: 'Changed while generating' }).where(eq(S.projects.id, job.id));
      return checklistJson([{ title: 'Network', why: 'w', tasks: ['t'] }]);
    };
    const res = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({});
    expect(res.status).toBe(200);
    expect(res.body.generationDiscarded).toBe(true);
    expect(res.body.checklist).toMatchObject({
      status: 'failed', sections: [], generationError: 'Scope changed while this checklist was being generated. Retry to use the current scope.',
    });
  });

  it('PRJ-033: saving needs the current revision (409 otherwise); a ticked task saves', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    const sections = [{ id: 's1', title: 'Network', why: 'w', whyInferred: false, tasks: [{ id: 't1', text: 'Mount AP', completed: false }] }];
    expect((await pm.patch(P(`/projects/${job.id}/technician-checklist`)).send({ sections, revision: 'r' })).status).toBe(404);
    aiAnswer = () => checklistJson([{ title: 'Network', why: 'w', tasks: ['t'] }]);
    const generated = (await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({})).body.checklist;

    const ticked = [{ ...sections[0]!, title: 'Network (renamed)', tasks: [{ id: 't1', text: 'Mount AP', completed: true }] }];
    const saved = await pm.patch(P(`/projects/${job.id}/technician-checklist`)).send({ sections: ticked, revision: generated.revision });
    expect(saved.status).toBe(200);
    expect(saved.body.checklist).toMatchObject({ status: 'draft', sections: ticked });
    expect(saved.body.checklist.revision).not.toBe(generated.revision);
    const stale = await pm.patch(P(`/projects/${job.id}/technician-checklist`)).send({ sections, revision: generated.revision });
    expect(stale.status).toBe(409);
    expect(stale.body.message).toBe('Checklist changed elsewhere. Reload it before saving.');
    expect((await pm.patch(P(`/projects/${job.id}/technician-checklist`)).send({ sections: [{ id: 's1' }], revision: saved.body.checklist.revision })).status).toBe(400);
    expect((await va.patch(P(`/projects/${job.id}/technician-checklist`)).send({ sections, revision: saved.body.checklist.revision })).status).toBe(403);
    expect((await pm.get(P(`/projects/${job.id}/technician-checklist`))).body.checklist.sections).toEqual(ticked);
  });

  it('PRJ-034: a changed scope marks the checklist stale and keeps its edits', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    aiAnswer = () => checklistJson([{ title: 'Network', why: 'w', tasks: ['t'] }]);
    const generated = (await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({})).body;
    expect(generated.stale).toBe(false);
    await pm.patch(P(`/projects/${job.id}`)).send({ scopeOfWork: `${SCOPE}\n- Add a rack` });
    const after = (await pm.get(P(`/projects/${job.id}/technician-checklist`))).body;
    expect(after.stale).toBe(true);
    expect(after.checklist.sections).toEqual(generated.checklist.sections);
  });

  it('PRJ-032: each D-Tools-imported project gets a checklist after the import commits; an AI failure never rolls the import back', async () => {
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const ok = dtoolsProject('dt-ok');
    const broken = dtoolsProject('dt-broken');
    dtoolsFixture = {
      list: [ok, broken],
      details: {
        'dt-ok': dtoolsDetail(ok, { scopeOfWork: '<p>Mount the TV</p>', items: [dtoolsItem(1)] }),
        'dt-broken': dtoolsDetail(broken, { scopeOfWork: '<p>Wire the rack</p>', items: [dtoolsItem(2)] }),
      },
    };
    aiAnswer = ({ user }) => (user.includes('Wire the rack') ? 'not json' : checklistJson([{ title: 'TV', why: 'w', tasks: ['Mount the TV'] }]));
    const result = await runDToolsImport({ trigger: 'manual', dtoolsProjectIds: ['dt-ok', 'dt-broken'] });
    expect(result).toMatchObject({ status: 'succeeded', count: 2 });
    const rows = await db.select({ name: S.projects.name, status: S.technicianChecklists.status })
      .from(S.technicianChecklists).innerJoin(S.projects, eq(S.projects.id, S.technicianChecklists.projectId)).orderBy(S.projects.name);
    expect(rows).toEqual([{ name: 'Job dt-broken', status: 'failed' }, { name: 'Job dt-ok', status: 'draft' }]);
    expect((await db.select().from(S.items)).length).toBe(2);
  });
});

// ============================================================================================================
describe('Project documents', () => {
  it('PRJ-035: managers upload PDF, Office, image and text files under Floor Plan, Proposal or Other, with the uploader’s name', async () => {
    const { pm, va, ed } = await people();
    const job = await newProject(pm);
    const up = await ed.post(P(`/projects/${job.id}/documents`)).field('category', 'Proposal').attach('file', PDF, 'Proposal v2.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body).toMatchObject({ fileName: 'Proposal v2.pdf', category: 'Proposal', mimeType: 'application/pdf', fileSize: PDF.length, uploadedByName: 'Eddie Editor' });
    expect(up.body.storageKey).toMatch(new RegExp(`^project-documents/${job.id}/.+-Proposal_v2\\.pdf$`));
    expect(await stored(up.body.storageKey)).toBe(true);
    for (const [name, mime] of [['plan.png', 'image/png'], ['notes.txt', 'text/plain'], ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']]) {
      const res = await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Floor Plan').attach('file', Buffer.from('x'), name!);
      expect(res.status, name).toBe(201);
      expect(res.body.mimeType).toBe(mime);
    }
    const exe = await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Other').attach('file', Buffer.from('MZ'), 'setup.exe');
    expect(exe.status).toBe(400);
    expect(exe.body.message).toMatch(/Unsupported file type/);
    const category = await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Photos').attach('file', PDF, 'a.pdf');
    expect(category.status).toBe(400);
    expect(category.body.message).toBe('Choose Floor Plan, Proposal, or Other as the category');
    expect((await va.post(P(`/projects/${job.id}/documents`)).field('category', 'Other').attach('file', PDF, 'a.pdf')).status).toBe(403);
    await setFeatureRequested('project_documents', false);
    const off = await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Other').attach('file', PDF, 'a.pdf');
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('featureDisabled');
    expect((await db.select().from(S.projectDocuments)).length).toBe(4);
  });

  it('PRJ-036: everyone with Projects access lists documents; PDFs open inline, ?download=1 and other types download', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm);
    const pdf = (await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Floor Plan').attach('file', PDF, 'Floor plan.pdf')).body;
    const txt = (await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Other').attach('file', Buffer.from('Gate code'), 'notes.txt')).body;
    const list = await va.get(P(`/projects/${job.id}/documents`));
    expect(list.status).toBe(200);
    expect((list.body as S.ProjectDocument[]).map((d) => d.category).sort()).toEqual(['Floor Plan', 'Other']);

    const inline = await va.get(P(`/project-documents/${pdf.id}/file`));
    expect(inline.status).toBe(200);
    expect(inline.headers['content-type']).toBe('application/pdf');
    expect(inline.headers['content-disposition']).toBe(`inline; filename="Floor plan.pdf"; filename*=UTF-8''Floor%20plan.pdf`);
    expect(inline.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.from(inline.body).equals(PDF)).toBe(true);
    expect((await va.get(P(`/project-documents/${pdf.id}/file?download=1`))).headers['content-disposition']).toMatch(/^attachment;/);
    const text = await va.get(P(`/project-documents/${txt.id}/file`));
    expect(text.headers['content-disposition']).toMatch(/^attachment; filename="notes.txt"/);
    expect(text.text).toBe('Gate code');
    expect((await va.get(P('/project-documents/missing/file'))).status).toBe(404);
  });

  it('PRJ-037: deleting a document removes the stored file and the row; view-only people cannot', async () => {
    const { pm, va, ed } = await people();
    const job = await newProject(pm);
    const doc = (await pm.post(P(`/projects/${job.id}/documents`)).field('category', 'Other').attach('file', PDF, 'a.pdf')).body;
    expect((await va.delete(P(`/project-documents/${doc.id}`))).status).toBe(403);
    const res = await ed.delete(P(`/project-documents/${doc.id}`));
    expect(res.body).toEqual({ success: true });
    expect(await stored(doc.storageKey)).toBe(false);
    expect(await db.select().from(S.projectDocuments)).toEqual([]);
    expect((await ed.delete(P(`/project-documents/${doc.id}`))).status).toBe(404);
  });
});

// ============================================================================================================
describe('Equipment items', () => {
  it('PRJ-043: the Devices view sums quantities per device name and skips Returned, dropped and placeholder rows', () => {
    const item = (o: Partial<S.Item>) => ({ qtyRequired: 1, qtyOrdered: 0, qtyFromLocker: 0, lastUpdatedStatus1: 'Ordered', inBinReady: 'No', installed: 'No', ...o }) as S.Item;
    const summaries = aggregateDeviceSummaries([
      item({ itemName: 'Sonos Amp', qtyRequired: 2, inBinReady: 'Yes', qtyFromLocker: 5, system: 'Audio', vendor: 'SnapAV' }),
      item({ itemName: ' sonos amp ', qtyRequired: 1, installed: 'Yes', inBinReady: 'N/A', lastUpdatedStatus1: 'Onsite' }),
      item({ itemName: 'Sonos Amp', qtyRequired: 3, lastUpdatedStatus1: 'Returned' }),
      item({ itemName: 'Dropped', qtyRequired: 0, lastUpdatedStatus1: 'Not Ordered' }),
      item({ itemName: '[Add network items]', qtyRequired: 0 }),
      item({ itemName: 'Cat6 Cable', qtyRequired: 4, pickupLocation1: 'Locker' }),
    ]);
    expect(summaries.map(({ name, total, staged, atLocker, installed, hasNotReady }) => ({ name, total, staged, atLocker, installed, hasNotReady }))).toEqual([
      { name: 'Cat6 Cable', total: 4, staged: 0, atLocker: 0, installed: 0, hasNotReady: true },
      { name: 'Sonos Amp', total: 3, staged: 2, atLocker: 2, installed: 1, hasNotReady: false },
    ]);
    expect(filterDeviceSummaries(summaries, 'snapav', null).map((s) => s.name)).toEqual(['Sonos Amp']);
    expect(filterDeviceSummaries(summaries, 'locker', null).map((s) => s.name)).toEqual(['Cat6 Cable']);
    expect(filterDeviceSummaries(summaries, '', 'not-ready').map((s) => s.name)).toEqual(['Cat6 Cable']);
    expect(filterDeviceSummaries(summaries, '', 'ready').map((s) => s.name)).toEqual(['Sonos Amp']);
    expect(filterDeviceSummaries(summaries, '', 'installed').map((s) => s.name)).toEqual(['Sonos Amp']);
    expect(filterDeviceSummaries(summaries, '', null, 'onsite').map((s) => s.name)).toEqual(['Sonos Amp']);
  });

  it('PRJ-047: status menus keep the stored order but show Van second', () => {
    const opt = (value: string, sortOrder: number) => ({ id: value, type: 'status', value, sortOrder, isActive: true, color: null }) as S.DropdownOption;
    const stored = [opt('Onsite', 8), opt('Not Ordered', 1), opt('Van', 7), opt('Ordered', 2), opt('Locker', 6)];
    expect(sortStatusOptionsForDisplay(stored).map((o) => o.value)).toEqual(['Not Ordered', 'Van', 'Ordered', 'Locker', 'Onsite']);
    expect(stored.map((o) => o.value)).toEqual(['Onsite', 'Not Ordered', 'Van', 'Ordered', 'Locker']);
    expect(sortStatusOptionsForDisplay([opt(' van ', 3)]).map((o) => o.value)).toEqual([' van ']);
  });

  it('PRJ-050: the location list is every room on D-Tools-imported projects, trimmed and sorted', async () => {
    const { pm, va } = await people();
    const [linked] = await db.insert(S.projects).values({ name: 'D-Tools job', dtoolsProjectId: 'dt-rooms', status: 'Active' }).returning();
    const plain = await newProject(pm);
    await db.insert(S.items).values([
      { projectId: linked!.id, itemName: 'A', location: ' Kitchen ' },
      { projectId: linked!.id, itemName: 'B', location: 'den' },
      { projectId: linked!.id, itemName: 'C', location: 'Kitchen' },
      { projectId: linked!.id, itemName: 'D', location: '  ' },
      { projectId: plain.id, itemName: 'E', location: 'Garage' },
    ]);
    const res = await va.get(P('/item-locations'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual(['den', 'Kitchen']);
  });

  it('PRJ-051: anyone who can edit Projects adds a dropdown option while editing an item', async () => {
    const { va, ed } = await people();
    const res = await ed.post(P('/dropdown-options')).send({ type: 'pickup_location', value: 'Garage' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ type: 'pickup_location', value: 'Garage', isActive: true });
    expect((await ed.post(P('/dropdown-options')).send({ type: 'pickup_location', value: '' })).status).toBe(400);
    expect((await va.post(P('/dropdown-options')).send({ type: 'pickup_location', value: 'Shed' })).status).toBe(403);
  });

  it('PRJ-052: extended cost = qty × cost − discount, recomputed on every save; money inputs drop $ and commas', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const made = await newItem(pm, job.id, { itemName: 'Display', qtyRequired: 2, costPerUnit: '$1,250.50' });
    expect(Number(made.costPerUnit)).toBe(1250.5);
    expect(Number(made.extendedCost)).toBe(2501);
    const discounted = (await pm.patch(P(`/items/${made.id}`)).send({ discount: '$1.50' })).body;
    expect(Number(discounted.discount)).toBe(1.5);
    expect(Number(discounted.extendedCost)).toBe(2499.5);
    const more = (await pm.patch(P(`/items/${made.id}`)).send({ qtyRequired: 3 })).body;
    expect(Number(more.extendedCost)).toBe(3750);
    expect((await pm.patch(P(`/items/${made.id}`)).send({ costPerUnit: '-5' })).status).toBe(400);
  });

  it('PRJ-053/054/058: status changes set staging, fill Qty Ordered and the empty Pickup 1', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Amp', qtyRequired: 3, inBinReady: 'No' });
    const patch = async (body: Record<string, unknown>) => {
      const res = await pm.patch(P(`/items/${line.id}`)).send(body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as S.Item;
    };
    // PRJ-054: Ordered fills Qty Ordered with Qty Required.
    expect(await patch({ lastUpdatedStatus1: 'Ordered' })).toMatchObject({ qtyOrdered: 3, inBinReady: 'No' });
    // PRJ-053: N/A statuses, Van → Taken, and back to No when leaving an N/A status.
    expect((await patch({ lastUpdatedStatus1: 'Client Supplied' })).inBinReady).toBe('N/A');
    expect((await patch({ lastUpdatedStatus1: 'In Transit' })).inBinReady).toBe('No');
    expect((await patch({ lastUpdatedStatus1: 'On-site' })).inBinReady).toBe('N/A');
    expect((await patch({ lastUpdatedStatus1: 'onsite' })).inBinReady).toBe('N/A');
    expect((await patch({ lastUpdatedStatus1: 'Van' })).inBinReady).toBe('Taken');
    expect((await patch({ lastUpdatedStatus1: 'Ordered' })).inBinReady).toBe('Taken');
    // PRJ-058: Couriered fills an empty Pickup 1 with On-site (and sets N/A); Inventory fills Locker; never overwrites.
    expect(await patch({ lastUpdatedStatus1: 'Couriered' })).toMatchObject({ inBinReady: 'N/A', pickupLocation1: 'On-site' });
    expect((await patch({ lastUpdatedStatus1: 'Ordered', pickupLocation1: '' })).inBinReady).toBe('No');
    expect((await patch({ lastUpdatedStatus1: 'Inventory' })).pickupLocation1).toBe('Locker');
    await patch({ lastUpdatedStatus1: 'Ordered', pickupLocation1: 'Staples' });
    expect((await patch({ lastUpdatedStatus1: 'Inventory' })).pickupLocation1).toBe('Staples');
  });

  it('PRJ-056 (server side): the payload the table sends for Returned saves staging N/A and installed No', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Mount', inBinReady: 'Yes', installed: 'Yes' });
    // materials-table.tsx updateStatus(item, "Returned") sends exactly this.
    const res = await pm.patch(P(`/items/${line.id}`)).send({ lastUpdatedStatus1: 'Returned', inBinReady: 'N/A', installed: 'No', testedProvisioned: 'No' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lastUpdatedStatus1: 'Returned', inBinReady: 'N/A', installed: 'No' });
  });

  // Was a bug in the Replit app too; fixed on Ben's go-ahead (Dec 9): PATCH /api/items/:id validates with a zod object that has no testedProvisioned
  // field (routes.ts:1162-1186), so the "tested No" that the table sends with Returned is silently dropped and a
  // returned item still counts as tested (testedItems on the project).
  it('PRJ-056: choosing Returned also clears Tested', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Mount', inBinReady: 'Yes', installed: 'Yes' });
    await db.update(S.items).set({ testedProvisioned: 'Yes' }).where(eq(S.items.id, line.id));
    await pm.patch(P(`/items/${line.id}`)).send({ lastUpdatedStatus1: 'Returned', inBinReady: 'N/A', installed: 'No', testedProvisioned: 'No' });
    expect((await itemRow(line.id)).testedProvisioned).toBe('No');
  });

  it('PRJ-059: each changed field writes one activity row with the person’s name; the Activity tab reads them', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Amp', qtyRequired: 1, vendor: 'SnapAV' });
    await pm.patch(P(`/items/${line.id}`)).send({ itemName: 'Sonos Amp', qtyRequired: 2, vendor: 'SnapAV' });
    const log = await va.get(P(`/items/${line.id}/activity`));
    expect(log.status).toBe(200);
    const rows = (log.body as S.ItemActivityLog[]).map(({ fieldName, oldValue, newValue, userName, changeType }) => ({ fieldName, oldValue, newValue, userName, changeType }));
    // vendor was re-sent unchanged: no row for it.
    expect(rows.sort((a, b) => a.fieldName.localeCompare(b.fieldName))).toEqual([
      { fieldName: 'itemName', oldValue: 'Amp', newValue: 'Sonos Amp', userName: 'Pat Manager', changeType: 'update' },
      { fieldName: 'qtyRequired', oldValue: '1', newValue: '2', userName: 'Pat Manager', changeType: 'update' },
    ]);
  });

  it('PRJ-060: duplicating an item copies every field except the Inventory note into the same project', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, {
      itemName: 'Sonos Amp', qtyRequired: 2, qtyOrdered: 2, costPerUnit: '499', system: 'Audio & Video', location: 'Den', vendor: 'SnapAV',
      lastUpdatedStatus1: 'Ordered', inBinReady: 'No', installLocation: 'Rack', serialMacIp: 'SN1', comments: 'PO 77',
    });
    await db.update(S.items).set({ inventoryReservedNote: 'Available', modelPartSku: 'AMPG1' }).where(eq(S.items.id, line.id));
    const dup = await pm.post(P(`/items/${line.id}/duplicate`)).send({});
    expect(dup.status).toBe(201);
    const original = await itemRow(line.id);
    const copy = await itemRow(dup.body.id);
    const { id: _a, createdAt: _b, updatedAt: _c, inventoryReservedNote: noteA, updatedByUserId: _d, ...fieldsA } = original;
    const { id: _e, createdAt: _f, updatedAt: _g, inventoryReservedNote: noteB, updatedByUserId: _h, ...fieldsB } = copy;
    expect(fieldsB).toEqual(fieldsA);
    expect(noteA).toBe('Available');
    expect(noteB).toBeNull();
    expect((await pm.post(P('/items/missing/duplicate')).send({})).status).toBe(404);
  });

  it('PRJ-063: renaming a Location or System heading renames every matching item, including the General / Uncategorized defaults', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const other = await newProject(pm);
    const a = await newItem(pm, job.id, { itemName: 'A', system: 'Network', location: 'Den' });
    const b = await newItem(pm, job.id, { itemName: 'B' });
    const c = await newItem(pm, job.id, { itemName: 'C', system: 'Network' });
    const elsewhere = await newItem(pm, other.id, { itemName: 'D', system: 'Network' });
    const sys = await pm.patch(P(`/projects/${job.id}/rename-group`)).send({ field: 'system', oldValue: 'Network', newValue: ' Networking ' });
    expect(sys.body).toEqual({ updatedCount: 2 });
    const loc = await pm.patch(P(`/projects/${job.id}/rename-group`)).send({ field: 'location', oldValue: 'General', newValue: 'Garage' });
    expect(loc.body).toEqual({ updatedCount: 2 });
    const unc = await pm.patch(P(`/projects/${job.id}/rename-group`)).send({ field: 'system', oldValue: 'Uncategorized', newValue: 'Sundries' });
    expect(unc.body).toEqual({ updatedCount: 1 });
    expect(await itemRow(a.id)).toMatchObject({ system: 'Networking', location: 'Den' });
    expect(await itemRow(b.id)).toMatchObject({ system: 'Sundries', location: 'Garage' });
    expect(await itemRow(c.id)).toMatchObject({ system: 'Networking', location: 'Garage' });
    expect((await itemRow(elsewhere.id)).system).toBe('Network');
    expect((await pm.patch(P(`/projects/${job.id}/rename-group`)).send({ field: 'vendor', oldValue: 'a', newValue: 'b' })).status).toBe(400);
    expect((await pm.patch(P(`/projects/${job.id}/rename-group`)).send({ field: 'system', oldValue: 'a', newValue: '   ' })).status).toBe(400);
  });

  it('PRJ-064: item comments are append-only and counted per item for the project', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm);
    const a = await newItem(pm, job.id, { itemName: 'A' });
    const b = await newItem(pm, job.id, { itemName: 'B' });
    for (const [id, content] of [[a.id, 'SO 1001'], [a.id, 'PO 2002'], [b.id, 'Back-ordered']] as const) {
      expect((await pm.post(P(`/items/${id}/comments`)).send({ content })).status).toBe(201);
    }
    expect((await pm.post(P(`/items/${a.id}/comments`)).send({ content: '' })).status).toBe(400);
    expect((await va.post(P(`/items/${a.id}/comments`)).send({ content: 'x' })).status).toBe(403);
    expect((await va.get(P(`/projects/${job.id}/comment-counts`))).body).toEqual({ [a.id]: 2, [b.id]: 1 });
    expect(((await va.get(P(`/items/${a.id}/comments`))).body as S.ItemComment[]).map((c) => c.content).sort()).toEqual(['PO 2002', 'SO 1001']);
  });
});

// ============================================================================================================
describe('Imports and exports', () => {
  it('PRJ-067/068/069/072: CSV import maps D-Tools export columns, splits by project name, skips nameless rows, renames systems and matches manuals', async () => {
    const { pm, va } = await people();
    await db.insert(S.productManuals).values({ name: 'Sonos Amp', fileName: 'amp.pdf', fileUrl: 'https://example.invalid/amp.pdf', fileSize: 0 });
    await newProject(pm, { name: 'Smith Residence' }); // never merged into
    const csv = [
      'Project Name,Room,System,Brand,Model,Part Number,Quantity,MSRP,Supplier,Client Supplied,Notes',
      'Smith Residence,Den,Entertainment,Sonos,Amp,AMPG1US1,2,699.00,SnapAV,no,"first line',
      'second line"',
      'Smith Residence,Den,Extra Parts & Materials,,,,1,5,,,',
      'Smith Residence,Den,Pool Control,,,,,,,,section header only',
      'Jones Office,Lobby,Network,Ubiquiti,U6-Pro,,1,179,SnapAV,yes,',
      'Jones Office,Lobby,,,,,1,1,,,',
    ].join('\n');
    expect((await va.post(P('/import/csv')).attach('file', Buffer.from(csv), 'export.csv')).status).toBe(403);
    const res = await pm.post(P('/import/csv')).attach('file', Buffer.from(csv), 'export.csv');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ success: true, projectsCreated: 2, itemsCreated: 2, rowsSkipped: 3 });
    expect(res.body.skippedRows.map((r: { rowNumber: number }) => r.rowNumber)).toEqual([4, 5, 7]);
    expect((res.body.projects as Array<{ name: string; itemCount: number }>).map(({ name, itemCount }) => ({ name, itemCount }))).toEqual([
      { name: 'Smith Residence', itemCount: 1 }, { name: 'Jones Office', itemCount: 1 },
    ]);
    expect((await db.select().from(S.projects).where(eq(S.projects.name, 'Smith Residence'))).length).toBe(2);

    const rows = await db.select().from(S.items).orderBy(S.items.itemName);
    expect(rows.map((i) => ({ itemName: i.itemName, location: i.location, system: i.system, modelPartSku: i.modelPartSku, qtyRequired: i.qtyRequired, costPerUnit: Number(i.costPerUnit), whoSuppliesItem: i.whoSuppliesItem, lastUpdatedStatus1: i.lastUpdatedStatus1, inBinReady: i.inBinReady }))).toEqual([
      { itemName: 'Sonos Amp', location: 'Den', system: 'Audio & Video', modelPartSku: 'AMPG1US1', qtyRequired: 2, costPerUnit: 699, whoSuppliesItem: 'SnapAV', lastUpdatedStatus1: 'Not Ordered', inBinReady: 'No' },
      { itemName: 'Ubiquiti U6-Pro', location: 'Lobby', system: 'Network', modelPartSku: null, qtyRequired: 1, costPerUnit: 179, whoSuppliesItem: 'SnapAV', lastUpdatedStatus1: 'Client Supplied', inBinReady: 'Yes' },
    ]);
    expect(rows[0]!.comments).toBe('first line\nsecond line');
    const systems = ((await pm.get(P('/dropdown-options'))).body as S.DropdownOption[]).filter((o) => o.type === 'system').map((o) => o.value).sort();
    expect(systems).toEqual(['Audio & Video', 'Network', 'Pool Control', 'Sundries']);
    // PRJ-072: manuals are matched in the background after the import.
    const links = await until(() => db.select().from(S.itemManuals), (l) => l.length > 0);
    expect(links.map((l) => l.itemId)).toEqual([rows[0]!.id]);
  });

  it('PRJ-070: Excel import makes a project per sheet (not "template" sheets), builds names from brand + model and converts date serials', async () => {
    const { pm, va } = await people();
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item Name', 'Qty Required'], ['Should not import', 1]]), 'Master TEMPLATE');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['Group', 'Brand', 'Model', 'Qty Required', 'Cost (per unit)', 'Order Date', 'Comments / Notes'],
      ['Entertainment', 'Sonos', 'Arc', 1, '$899.00', 46000, 'Wall mount'],
      ['NETWORK', '', '', 2, 5, '', 'Section header'],
      ['Extra Parts & Materials', 'Monoprice', 'HDMI 6ft', '3', '12', '2026-12-01', ''],
    ]), 'Davis Home');
    const file = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    expect((await va.post(P('/import/excel')).attach('file', file, 'jobs.xlsx')).status).toBe(403);
    const res = await pm.post(P('/import/excel')).attach('file', file, 'jobs.xlsx');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ projectsCreated: 1, itemsCreated: 2, rowsSkipped: 1 });
    expect((await db.select().from(S.projects)).map((p) => p.name)).toEqual(['Davis Home']);
    const rows = await db.select().from(S.items).orderBy(S.items.itemName);
    expect(rows.map((i) => ({ itemName: i.itemName, system: i.system, qtyRequired: i.qtyRequired, costPerUnit: Number(i.costPerUnit), orderDate: i.orderDate, comments: i.comments }))).toEqual([
      { itemName: 'Monoprice HDMI 6ft', system: 'Sundries', qtyRequired: 3, costPerUnit: 12, orderDate: '2026-12-01', comments: null },
      { itemName: 'Sonos Arc', system: 'Audio & Video', qtyRequired: 1, costPerUnit: 899, orderDate: '2025-12-09', comments: 'Wall mount' },
    ]);
  });

  it('PRJ-073/074: Excel and CSV exports have the 30 canonical columns and every item, dropped rows included', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm, { name: 'Export job' });
    await newItem(pm, job.id, { itemName: 'Sonos Amp', qtyRequired: 2, costPerUnit: '500', system: 'Audio & Video' });
    await newItem(pm, job.id, { itemName: 'Dropped Line', qtyRequired: 0, lastUpdatedStatus1: 'Not Ordered' });
    const xlsx = await va.get(P(`/projects/${job.id}/export/excel`)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-disposition']).toBe('attachment; filename="Export job.xlsx"');
    const book = XLSX.read(xlsx.body as Buffer);
    expect(book.SheetNames).toEqual(['Export job']);
    const sheet = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['Export job']!, { header: 1 });
    expect(sheet[0]).toHaveLength(30);
    expect([sheet[0]![0], sheet[0]![3], sheet[0]![16], sheet[0]![29]]).toEqual(['Group', 'Item Name / Description', 'Extended Cost', 'Tested / Provisioned?']);
    expect(sheet.slice(1).map((r) => r[3]).sort()).toEqual(['Dropped Line', 'Sonos Amp']);
    expect(sheet.slice(1).find((r) => r[3] === 'Sonos Amp')![16]).toBe(1000);

    const csv = await va.get(P(`/projects/${job.id}/export/csv`));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    const lines = csv.text.trim().split('\n');
    expect(lines[0]!.split(',')).toHaveLength(30);
    expect(lines[0]).toMatch(/^Group,System,Item Type,Item Name,Qty Required/);
    expect(lines).toHaveLength(3);
  });
});

// ============================================================================================================
describe('D-Tools (fixture API)', () => {
  it('PRJ-076: the admin picker lists D-Tools projects with "already imported" and imports the selected ones once', async () => {
    const { pm, ed } = await people();
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const one = dtoolsProject('dt-1');
    const two = dtoolsProject('dt-2');
    dtoolsFixture = { list: [one, two], details: { 'dt-1': dtoolsDetail(one, { items: [dtoolsItem(1)] }), 'dt-2': dtoolsDetail(two) } };
    const [local] = await db.insert(S.projects).values({ name: 'Already here', dtoolsProjectId: 'dt-2', status: 'Active' }).returning();
    expect((await ed.get(P('/dtools/projects'))).status).toBe(403);
    const list = await pm.get(P('/dtools/projects'));
    expect(list.status).toBe(200);
    expect((list.body as Array<{ id: string; alreadyImported: boolean; localProjectId: string | null; number: string }>).map(({ id, alreadyImported, localProjectId, number }) => ({ id, alreadyImported, localProjectId, number }))).toEqual([
      { id: 'dt-1', alreadyImported: false, localProjectId: null, number: 'P-dt-1' },
      { id: 'dt-2', alreadyImported: true, localProjectId: local!.id, number: 'P-dt-2' },
    ]);
    const imported = await pm.post(P('/dtools/import')).send({ dtoolsProjectIds: ['dt-1'] });
    expect(imported.status, JSON.stringify(imported.body)).toBe(201);
    expect(imported.body).toMatchObject({ count: 1, status: 'succeeded' });
    // SPN-050 (platform review 5.1, intended change): importing projects that are already here merges them
    // (with a difference report) instead of refusing; still never a second copy.
    const again = await pm.post(P('/dtools/import')).send({ dtoolsProjectIds: ['dt-1', 'dt-2'] });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body).toMatchObject({ count: 0 });
    expect(again.body.merged).toHaveLength(2);
    expect(await db.select().from(S.projects)).toHaveLength(2);
    expect((await pm.post(P('/dtools/import')).send({ dtoolsProjectIds: [] })).status).toBe(400);
  });

  it('PRJ-077/078: D-Tools items and projects are mapped field by field; systems are renamed or added', async () => {
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const done = dtoolsProject('dt-done', { name: 'Davis Theater', number: 'P-77', clientName: 'Pat Davis', systemState: 'Completed' });
    const archived = dtoolsProject('dt-arch', { name: 'Old Job', isArchived: true });
    dtoolsFixture = {
      list: [done, archived],
      details: {
        'dt-done': dtoolsDetail(done, {
          scopeOfWork: '<p>Install the <b>theater</b></p>',
          siteAddress: { name: null, addressLine1: '9 Elm St', addressLine2: null, city: 'Media', state: 'PA', postalCode: '19063', country: 'US' },
          systems: [{ id: 1, name: 'Entertainment' }, { id: 2, name: 'Extra Parts & Materials' }, { id: 3, name: 'Pool Control' }],
          locations: [{ id: 10, name: 'Theater', fullName: 'Basement > Theater' }],
          items: [
            dtoolsItem(1, { brand: 'Sony', model: 'XR-85', partNumber: 'XR85X90L', category: 'Video>Displays>TV', supplier: 'SnapAV', unitCost: 2000, msrp: 2500, discount: 100, quantity: 2, shortDescription: '85in TV', description: '<p>Wall <b>mount</b></p>', systemId: 1, locationId: 10 }),
            dtoolsItem(2, { name: 'HDMI cable', unitCost: null, msrp: 20, quantity: 3, systemId: 2 }),
            dtoolsItem(3, { name: 'Client TV', isClientSupplied: true, systemId: 3 }),
            dtoolsItem(4, { name: 'Programming', type: 'Labor', quantity: 5 }),
          ],
        }),
        'dt-arch': dtoolsDetail(archived),
      },
    };
    const result = await runDToolsImport({ trigger: 'manual', dtoolsProjectIds: ['dt-done', 'dt-arch'] });
    expect(result).toMatchObject({ status: 'succeeded', count: 2 });
    const projects = await db.select().from(S.projects).orderBy(S.projects.name);
    expect(projects.map((p) => ({ name: p.name, status: p.status, clientName: p.clientName, dtoolsProjectNumber: p.dtoolsProjectNumber, projectDate: p.projectDate }))).toEqual([
      { name: 'Davis Theater', status: 'Complete', clientName: 'Pat Davis', dtoolsProjectNumber: 'P-77', projectDate: '2026-03-04' },
      { name: 'Old Job', status: 'Archived', clientName: 'Fixture Client', dtoolsProjectNumber: 'P-dt-arch', projectDate: '2026-03-04' },
    ]);
    expect(projects[0]!.scopeOfWork).toBe('Install the theater');
    expect(projects[0]!.siteAddress).toBe('9 Elm St\nMedia, PA\n19063');
    const rows = await db.select().from(S.items).orderBy(S.items.itemName);
    expect(rows.map((i) => ({
      itemName: i.itemName, system: i.system, location: i.location, itemType: i.itemType, brand: i.brand, modelPartSku: i.modelPartSku, category: i.category,
      vendor: i.vendor, qtyRequired: i.qtyRequired, costPerUnit: Number(i.costPerUnit), discount: i.discount === null ? null : Number(i.discount),
      extendedCost: Number(i.extendedCost), itemDescription: i.itemDescription, comments: i.comments, lastUpdatedStatus1: i.lastUpdatedStatus1,
      whoSuppliesItem: i.whoSuppliesItem, inBinReady: i.inBinReady,
    }))).toEqual([
      { itemName: 'Client TV', system: 'Pool Control', location: null, itemType: 'Equipment', brand: null, modelPartSku: null, category: null, vendor: null, qtyRequired: 1, costPerUnit: 10, discount: null, extendedCost: 10, itemDescription: null, comments: null, lastUpdatedStatus1: 'Client Supplied', whoSuppliesItem: 'Client', inBinReady: 'N/A' },
      { itemName: 'HDMI cable', system: 'Sundries', location: null, itemType: 'Equipment', brand: null, modelPartSku: null, category: null, vendor: null, qtyRequired: 3, costPerUnit: 20, discount: null, extendedCost: 60, itemDescription: null, comments: null, lastUpdatedStatus1: null, whoSuppliesItem: null, inBinReady: '- -' },
      { itemName: 'Sony XR-85', system: 'Audio & Video', location: 'Basement > Theater', itemType: 'Equipment', brand: 'Sony', modelPartSku: 'XR85X90L', category: 'Video', vendor: 'SnapAV', qtyRequired: 2, costPerUnit: 2000, discount: 100, extendedCost: 3900, itemDescription: '85in TV', comments: 'Wall mount', lastUpdatedStatus1: null, whoSuppliesItem: null, inBinReady: '- -' },
    ]);
    const systems = (await db.select().from(S.dropdownOptions).where(eq(S.dropdownOptions.type, 'system'))).map((o) => o.value).sort();
    expect(systems).toEqual(['Audio & Video', 'Pool Control', 'Sundries']);
  });

  it('PRJ-084 (changed: hourly ProTech OS job): projects-dtools-import runs the 12-hour import only when D-Tools is set up and switched on', async () => {
    const job = listJobs().find((j) => j.name === 'projects-dtools-import');
    expect(job?.schedule).toBe('29 * * * *');
    expect(await runJob(db, 'projects-dtools-import')).toEqual({ status: 'ok', detail: 'D-Tools is not configured' });
    process.env.DTOOLS_API_KEY = 'fixture-key';
    await setFeatureRequested('dtools_auto_import', false);
    expect(await runJob(db, 'projects-dtools-import')).toEqual({ status: 'ok', detail: 'automatic import is switched off' });
    await setFeatureRequested('dtools_auto_import', true);
    dtoolsFixture = { list: [dtoolsProject('dt-base')], details: {} };
    const first = await runJob(db, 'projects-dtools-import');
    expect(first.status).toBe('ok');
    expect(JSON.parse(first.detail!)).toMatchObject({ status: 'succeeded', count: 0, baselineEstablished: true });
    // Not due again for 12 hours: the next hourly run reads the persisted time and skips.
    const [settings] = await db.select().from(S.dtoolsImportSettings).where(eq(S.dtoolsImportSettings.id, DTOOLS_IMPORT_SETTINGS_ID));
    expect(settings!.nextCheckAt!.getTime() - settings!.lastCheckedAt!.getTime()).toBe(12 * 60 * 60 * 1000);
    dtoolsFixture.list.push(dtoolsProject('dt-new'));
    expect(JSON.parse((await runJob(db, 'projects-dtools-import')).detail!)).toMatchObject({ status: 'skipped' });
    expect(await db.select().from(S.projects)).toEqual([]);
  });

  it('PRJ-085: the automatic-import panel shows status and history; pause is audited; Sync now runs while paused without re-enabling', async () => {
    const { pm, ed } = await people();
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const newOne = dtoolsProject('dt-now');
    dtoolsFixture = { list: [newOne], details: { 'dt-now': dtoolsDetail(newOne, { items: [dtoolsItem(1)] }) } };
    expect((await ed.get(P('/admin/dtools/import'))).status).toBe(403);
    const paused = await pm.patch(P('/admin/dtools/import/settings')).send({ enabled: false });
    expect(paused.status).toBe(200);
    expect(paused.body.enabled).toBe(false);
    const run = await pm.post(P('/admin/dtools/import/run')).send({});
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: 'succeeded', baselineEstablished: true });
    const status = await pm.get(P('/admin/dtools/import'));
    expect(status.body).toMatchObject({ configured: true, enabled: false, schedulerProcessLifetimeOnly: true });
    expect(status.body.history).toHaveLength(1);
    expect(status.body.history[0]).toMatchObject({ trigger: 'manual', status: 'succeeded' });
    expect((await pm.get(P('/admin/dtools/import/history'))).body.history).toHaveLength(1);
    expect((await pm.get(P('/admin/dtools/import/status'))).body.enabled).toBe(false);
    expect(JSON.stringify(status.body)).not.toContain('fixture-key');
  });

  it('PRJ-087: without a D-Tools key the status says not configured and the picker explains it', async () => {
    const { pm } = await people();
    expect((await pm.get(P('/dtools/status'))).body).toEqual({ configured: false });
    const list = await pm.get(P('/dtools/projects'));
    expect(list.status).toBe(400);
    expect(list.body.message).toBe('D-Tools API key is not configured');
    expect((await pm.post(P('/admin/dtools/import/run')).send({})).status).toBe(400);
    await setFeatureRequested('dtools', false);
    expect((await pm.get(P('/dtools/status'))).status).toBe(403);
  });
});

// ============================================================================================================
describe('Package Tracker sync (changed: the ProTrack module inside ProTech OS)', () => {
  it('PRJ-091/092: the 30-minute sweep is a job; off by default; switched on, a sync asks the ProTrack module in-process', async () => {
    const { pm, ed } = await people();
    const sweep = listJobs().find((j) => j.name === 'projects-package-sync');
    expect(sweep?.schedule).toBe('*/30 * * * *');
    await setFeatureRequested('package_tracker_app', true); // as seeded on a real first start
    const job = await newProject(pm);
    await newItem(pm, job.id, { itemName: 'Amp' });
    // Off by default (no stored setting), so the route refuses as a switched-off feature and calls nothing.
    const off = await pm.post(P(`/projects/${job.id}/sync-packages`)).send({});
    expect(off.body).toMatchObject({ code: 'featureDisabled', featureId: 'package_sync' });
    expect(await runJob(db, 'projects-package-sync')).toMatchObject({ status: 'ok' });
    expect((await ed.patch(P('/settings/package-sync')).send({ enabled: true })).status).toBe(403);
    const on = await pm.patch(P('/settings/package-sync')).send({ enabled: true });
    expect(on.body).toEqual({ enabled: true });
    expect((await pm.get(P('/settings/package-sync'))).body).toEqual({ enabled: true });
    // Switched on, Projects reads ProTrack's packages over its private 127.0.0.1 address: nothing leaves the server.
    const synced = await pm.post(P(`/projects/${job.id}/sync-packages`)).send({});
    expect(synced.status).toBe(200);
    expect(synced.body).toMatchObject({ matches: [], synced: 0 });
    expect(outbound).toEqual([]);
  });

  // Was a port bug (fixed): on a fresh ProTech OS database the package-sync row (dropdown_options app_setting) does not exist.
  // getPackageSyncEnabled()/readRequestedFeatures() then report package sync ON (feature-settings.ts:79 only
  // overrides when the row exists; storage.ts:351 defaults to true), while packageSyncEnabled() in
  // package-sync.ts fails closed (OFF). Settings → Features shows the switch on, and every project page with
  // items calls sync-packages and toasts "Package sync is off".
  it('PRJ-092: on a fresh install Settings reports package sync off, as the sync itself does', async () => {
    const { pm } = await people();
    expect((await pm.get(P('/settings/features'))).body.features.package_sync).toBe(false);
    expect((await pm.get(P('/settings/package-sync'))).body).toEqual({ enabled: false });
  });
});

describe('Inventory (changed: the Inventory module inside ProTech OS)', () => {
  it('PRJ-100: the projects-inventory-sync job copies Inventory’s reservation note onto the item, and clears it when Inventory no longer has one', async () => {
    const { pm } = await people();
    await setFeatureRequested('inventory_app', true); // as seeded on a real first start
    resetInventoryApp();
    expect((await pm.get('/api/inventory/locations')).status).toBe(200); // seeds Inventory's locations
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Sonos Amp' });
    const [warehouse] = await db.select().from(invLocations).where(eq(invLocations.name, 'Warehouse'));
    const [shelf] = await db.insert(invFolders).values({ locationId: warehouse!.id, name: 'Shelf A' }).returning();
    const [stock] = await db.insert(invItems).values({ folderId: shelf!.id, name: 'Sonos Amp', category: 'equipment', quantity: 1, sourceItemId: line.id }).returning();
    expect(await runProjectsInventorySync()).toMatch(/reserved notes refreshed$/);
    expect((await itemRow(line.id)).inventoryReservedNote).toBe('Available');
    // The drawer's refresh (GET ?refreshInventoryNote=1) reads it too, and nothing else on the item changes.
    expect((await pm.get(P(`/items/${line.id}?refreshInventoryNote=1`))).body.inventoryReservedNote).toBe('Available');
    await db.delete(invItems).where(eq(invItems.id, stock!.id));
    await runProjectsInventorySync();
    expect((await itemRow(line.id)).inventoryReservedNote).toBeNull();
  });
});

// ============================================================================================================
describe('Product manuals', () => {
  async function uploadManual(a: Agent, fileName: string, name?: string) {
    const req = a.post(P('/manuals/upload'));
    if (name) req.field('name', name);
    const res = await req.attach('file', PDF, fileName);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as S.ProductManual;
  }

  afterEach(async () => {
    await fsp.rm(path.resolve('uploads/manuals'), { recursive: true, force: true }).catch(() => undefined);
  });

  it('PRJ-101: managers upload PDFs to ProTech OS storage, named from the file; everyone with access lists them', async () => {
    const { pm, va, ed } = await people();
    const manual = await uploadManual(ed, 'Sonos Amp Manual.pdf');
    expect(manual).toMatchObject({ name: 'Sonos Amp Manual', fileName: 'Sonos Amp Manual.pdf', fileSize: PDF.length });
    expect(manual.fileUrl).toMatch(/^\/os-manuals\/manuals\/\d+-[a-z0-9]+-Sonos_Amp_Manual\.pdf$/);
    expect(await stored(manual.fileUrl.replace('/os-manuals/', ''))).toBe(true);
    const named = await uploadManual(pm, 'x.pdf', 'Lutron Caseta');
    expect(named.name).toBe('Lutron Caseta');
    expect(fs.existsSync(path.resolve('uploads/manuals', path.basename(manual.fileUrl)))).toBe(false); // staging file removed
    expect(((await va.get(P('/manuals'))).body as S.ProductManual[]).map((m) => m.name).sort()).toEqual(['Lutron Caseta', 'Sonos Amp Manual']);
    expect((await va.post(P('/manuals/upload')).attach('file', PDF, 'a.pdf')).status).toBe(403);
    expect((await pm.post(P('/manuals/upload')).attach('file', Buffer.from('MZ'), 'a.exe')).status).toBeGreaterThanOrEqual(400);
  });

  it('PRJ-102/106: managers add an http(s) link as a manual and link or unlink manuals on an item', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Sonos Amp' });
    expect((await pm.post(P('/manuals/add-link')).send({ name: 'Amp', url: 'ftp://example.invalid/a.pdf' })).status).toBe(400);
    expect((await pm.post(P('/manuals/add-link')).send({ name: 'Amp', url: 'not a url' })).status).toBe(400);
    expect((await pm.post(P('/manuals/add-link')).send({ url: 'https://example.invalid/a.pdf' })).status).toBe(400);
    const link = await pm.post(P('/manuals/add-link')).send({ name: 'Sonos Amp spec sheet', url: 'https://example.invalid/amp.pdf' });
    expect(link.status).toBe(201);
    expect(link.body).toMatchObject({ fileName: '__link__', fileUrl: 'https://example.invalid/amp.pdf', fileSize: 0 });
    const linked = await pm.post(P(`/items/${line.id}/manuals`)).send({ manualId: link.body.id });
    expect(linked.status).toBe(201);
    expect(linked.body.matchScore).toBeNull();
    expect((await pm.post(P(`/items/${line.id}/manuals`)).send({ manualId: link.body.id })).body.id).toBe(linked.body.id); // once
    const onItem = (await va.get(P(`/items/${line.id}/manuals`))).body;
    expect(onItem.map((m: { manual: { name: string } }) => m.manual.name)).toEqual(['Sonos Amp spec sheet']);
    expect((await va.delete(P(`/item-manuals/${linked.body.id}`))).status).toBe(403);
    expect((await pm.delete(P(`/item-manuals/${linked.body.id}`))).body).toEqual({ success: true });
    expect((await va.get(P(`/items/${line.id}/manuals`))).body).toEqual([]);
  });

  it('PRJ-103: manuals open from ProTech OS storage, can be renamed, and delete removes the file and every item link', async () => {
    const { pm, va } = await people();
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Sonos Amp' });
    const manual = await uploadManual(pm, 'amp.pdf');
    const opened = await va.get(P(`/_root${manual.fileUrl}`));
    expect(opened.status).toBe(200);
    expect(opened.headers['content-type']).toBe('application/pdf');
    expect(opened.headers['content-disposition']).toMatch(/^inline; filename=".+-amp\.pdf"$/);
    expect((await va.get(P('/_root/os-manuals/project-documents/secret.pdf'))).status).toBe(403);
    expect((await pm.patch(P(`/manuals/${manual.id}`)).send({ name: '  ' })).status).toBe(400);
    expect((await pm.patch(P(`/manuals/${manual.id}`)).send({ name: ' Sonos Amp ' })).body).toEqual({ success: true });
    expect((await db.select().from(S.productManuals))[0]!.name).toBe('Sonos Amp');
    await pm.post(P(`/items/${line.id}/manuals`)).send({ manualId: manual.id });
    expect((await va.delete(P(`/manuals/${manual.id}`))).status).toBe(403);
    expect((await pm.delete(P(`/manuals/${manual.id}`))).body).toEqual({ success: true });
    expect(await stored(manual.fileUrl.replace('/os-manuals/', ''))).toBe(false);
    expect(await db.select().from(S.itemManuals)).toEqual([]);
    expect(await db.select().from(S.productManuals)).toEqual([]);
  });

  it('PRJ-104: the ZIP holds every stored manual once, de-duplicates names and skips links', async () => {
    const { pm, va } = await people();
    await uploadManual(pm, 'a.pdf', 'Sonos Amp');
    await uploadManual(pm, 'b.pdf', 'Sonos Amp');
    await uploadManual(pm, 'c.pdf', 'Lutron: Caseta');
    await pm.post(P('/manuals/add-link')).send({ name: 'Web only', url: 'https://example.invalid/w.pdf' });
    const zip = await va.get(P('/manuals/download-zip')).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    expect(zip.headers['content-disposition']).toBe('attachment; filename="Product_Manuals.zip"');
    const body = zip.body as Buffer;
    const names: string[] = [];
    for (let at = body.indexOf('PK\x03\x04'); at >= 0; at = body.indexOf('PK\x03\x04', at + 4)) {
      names.push(body.subarray(at + 30, at + 30 + body.readUInt16LE(at + 26)).toString());
    }
    expect(names.sort()).toEqual(['Lutron_ Caseta.pdf', 'Sonos Amp (1).pdf', 'Sonos Amp.pdf']);
    await db.delete(S.productManuals);
    expect((await va.get(P('/manuals/download-zip'))).status).toBe(404);
  });

  it('PRJ-105: matching links the top three manuals scoring at least 0.4, replaces old automatic links and keeps manual ones', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    const amp = await newItem(pm, job.id, { itemName: 'Sonos Amp', brand: 'Sonos' });
    const dimmer = await newItem(pm, job.id, { itemName: 'Lutron Caseta Dimmer' });
    const m = async (name: string) => (await db.insert(S.productManuals).values({ name, fileName: `${name}.pdf`, fileUrl: `https://example.invalid/${encodeURIComponent(name)}`, fileSize: 0 }).returning())[0]!;
    const [exact, guide, port, unrelated, old, pinned, lutron] = [
      await m('Sonos Amp'), await m('Sonos Amp Guide'), await m('Sonos Port'), await m('Control4 Core 1'), await m('Old Manual'), await m('Hand Picked'), await m('Lutron Caseta'),
    ];
    await db.insert(S.itemManuals).values([{ itemId: amp.id, manualId: old.id, matchScore: '90' }, { itemId: amp.id, manualId: pinned.id, matchScore: null }]);
    // The matcher the imports, "Link to Items" and the drawer's Upload PDF all run.
    await autoMatchManualsForItems([amp, dimmer]);
    const links = await db.select().from(S.itemManuals).where(eq(S.itemManuals.itemId, amp.id));
    const byManual = new Map(links.map((l) => [l.manualId, l.matchScore === null ? null : Number(l.matchScore)]));
    expect(byManual.has(old.id)).toBe(false); // old automatic link replaced
    expect(byManual.get(pinned.id)).toBeNull(); // manual link kept
    expect(byManual.has(unrelated.id)).toBe(false);
    expect([byManual.get(exact.id), byManual.get(guide.id), byManual.get(port.id)]).toEqual([100, 100, 67]);
    expect(links.filter((l) => l.matchScore !== null)).toHaveLength(3);
    expect((await db.select().from(S.itemManuals).where(eq(S.itemManuals.itemId, dimmer.id))).map((l) => l.manualId)).toEqual([lutron.id]);
    // Running again changes nothing.
    await autoMatchManualsForItems([amp, dimmer]);
    expect((await db.select().from(S.itemManuals)).length).toBe(links.length + 1);
  });

  // Was a port bug (fixed): storage.ts:637 (getItemManualsByProject) builds `item_id = ANY(${itemIds})`. drizzle-orm 0.45 expands
  // a JS array into a parameter list, so Postgres gets ANY(($1)) / ANY(($1, $2)) and fails ("malformed array
  // literal"). GET /api/projects/:id/item-manuals (projects_list_project_manuals) and POST /api/manuals/match
  // ("Link to Items" on the Manuals page, and the drawer's Upload PDF) answer 500 as soon as a project has an item.
  it('PRJ-105/106: "Link to Items" and a project\'s item-manual list work when projects have items', async () => {
    const { pm, ed } = await people();
    const job = await newProject(pm);
    const amp = await newItem(pm, job.id, { itemName: 'Sonos Amp' });
    const [manual] = await db.insert(S.productManuals).values({ name: 'Sonos Amp', fileName: 'a.pdf', fileUrl: 'https://example.invalid/a.pdf', fileSize: 0 }).returning();
    const one = await ed.post(P('/manuals/match')).send({ projectId: job.id });
    expect(one.status).toBe(200);
    expect(one.body.matched).toBe(1);
    expect((await pm.post(P('/manuals/match')).send({})).body.message).toBe('Linked manuals across 1 projects');
    const list = await pm.get(P(`/projects/${job.id}/item-manuals`));
    expect(list.status).toBe(200);
    expect(list.body[amp.id].map((l: { manualId: string }) => l.manualId)).toEqual([manual!.id]);
  });

  it('PRJ-107: AI identification renames manuals to the exact D-Tools name or a "Brand Model" name, then re-links items', async () => {
    const { pm, va } = await people();
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const lib = dtoolsProject('dt-lib');
    dtoolsFixture = { list: [lib], details: { 'dt-lib': dtoolsDetail(lib, { items: [
      dtoolsItem(1, { brand: 'Sonos', model: 'Amp', partNumber: 'AMPG1US1', category: 'Audio>Amps' }),
      dtoolsItem(2, { type: 'Labor', name: 'Programming' }),
    ] }) } };
    const job = await newProject(pm);
    const line = await newItem(pm, job.id, { itemName: 'Sonos Amp' });
    const first = await uploadManual(pm, 'scan_0001.pdf');
    const second = await uploadManual(pm, 'ads-family.pdf');
    aiAnswer = ({ user }) => (user.includes('scan_0001.pdf')
      ? '```json\n{"name": "Sonos Amplifier", "dtoolsIndex": 0}\n```'
      : '{"name": "Adept Audio ADS Subwoofer", "dtoolsIndex": -1}');
    expect((await va.post(P('/manuals/ai-match')).send({ manualIds: [first.id] })).status).toBe(403);
    expect((await pm.post(P('/manuals/ai-match')).send({ manualIds: [] })).status).toBe(400);
    const res = await pm.post(P('/manuals/ai-match')).send({ manualIds: [first.id, second.id, 'missing'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ matched: 2, total: 3 });
    expect(aiCalls).toHaveLength(2);
    expect(aiCalls.every((c) => c.model === 'gpt-4o' && c.user.includes('0: Sonos Amp (Part#: AMPG1US1) [Audio]') && !c.user.includes('Programming'))).toBe(true);
    const names = new Map((await db.select().from(S.productManuals)).map((m) => [m.id, m.name]));
    expect(names.get(first.id)).toBe('Sonos Amp');
    expect(names.get(second.id)).toBe('Adept Audio ADS Subwoofer');
    expect((await db.select().from(S.itemManuals).where(eq(S.itemManuals.itemId, line.id))).map((l) => l.manualId)).toEqual([first.id]);
  });

  it('PRJ-108: at start-up, manuals still on local disk move to ProTech OS storage', async () => {
    const { pm } = await people();
    const name = `legacy-${randomUUID()}.pdf`;
    const local = path.resolve('uploads/manuals', name);
    await fsp.mkdir(path.dirname(local), { recursive: true });
    await fsp.writeFile(local, PDF);
    const [legacy] = await db.insert(S.productManuals).values({ name: 'Legacy', fileName: name, fileUrl: `/uploads/manuals/${name}`, fileSize: PDF.length }).returning();
    resetProjectsApp(); // the next request starts the app again, which runs the migration in the background
    expect((await pm.get(P('/dropdown-options'))).status).toBe(200);
    const moved = await until(async () => (await db.select().from(S.productManuals).where(eq(S.productManuals.id, legacy!.id)))[0]!, (m) => m.fileUrl.startsWith('/os-manuals/'));
    expect(moved.fileUrl).toBe(`/os-manuals/manuals/${name}`);
    expect(await stored(`manuals/${name}`)).toBe(true);
  });
});

// ============================================================================================================
describe('Settings', () => {
  it('PRJ-110: the app admin edits dropdown options: color, active, value, order and delete; others cannot', async () => {
    const { pm, ed, va } = await people();
    await pm.get(P('/dropdown-options')); // start-up seeding
    const statuses = ((await pm.get(P('/dropdown-options'))).body as S.DropdownOption[]).filter((o) => o.type === 'status');
    const van = statuses.find((o) => o.value === 'Van')!;
    const onsite = statuses.find((o) => o.value === 'Onsite')!;
    expect((await ed.patch(P(`/dropdown-options/${van.id}`)).send({ color: 'purple' })).status).toBe(403);
    expect((await va.patch(P(`/dropdown-options/${van.id}`)).send({ color: 'purple' })).status).toBe(403);
    expect((await pm.patch(P(`/dropdown-options/${van.id}`)).send({ color: 'purple', value: 'Van ', isActive: false })).body).toMatchObject({ color: 'purple', value: 'Van ', isActive: false });
    expect((await pm.patch(P(`/dropdown-options/${van.id}`)).send({ color: null })).body.color).toBeNull();
    expect((await pm.patch(P('/dropdown-options/missing')).send({ color: 'red' })).status).toBe(404);
    expect((await pm.post(P('/dropdown-options/reorder')).send({ items: [{ id: van.id, sortOrder: onsite.sortOrder }, { id: onsite.id, sortOrder: van.sortOrder }] })).body).toEqual({ success: true });
    const after = ((await pm.get(P('/dropdown-options'))).body as S.DropdownOption[]).filter((o) => o.type === 'status').map((o) => o.id);
    expect(after.indexOf(onsite.id)).toBeLessThan(after.indexOf(van.id));
    expect((await ed.post(P('/dropdown-options/reorder')).send({ items: [] })).status).toBe(403);
    expect((await ed.delete(P(`/dropdown-options/${van.id}`))).status).toBe(403);
    expect((await pm.delete(P(`/dropdown-options/${van.id}`))).status).toBe(204);
    expect((await db.select().from(S.dropdownOptions).where(eq(S.dropdownOptions.id, van.id)))).toEqual([]);
  });

  it('PRJ-111: the first start seeds the default lists (no demo project); later starts only restore a missing red Returned status', async () => {
    const { pm } = await people();
    const seeded = (await pm.get(P('/dropdown-options'))).body as S.DropdownOption[];
    const byType = (type: string) => seeded.filter((o) => o.type === type).map((o) => o.value);
    expect(byType('pickup_location')).toEqual(['Staples', 'Locker', "Ben's House", "Client's House", 'SnapAV', 'Home Depot', 'Lowes']);
    expect(byType('status')).toEqual(['Not Ordered', 'Ordered/Not Shipped', 'In Transit', 'Delivered', "Ben's House", 'Locker', 'Van', 'Onsite', 'Returned']);
    expect(seeded.find((o) => o.value === 'Returned')).toMatchObject({ color: 'red', sortOrder: 9 });
    for (const type of ['group', 'item_type', 'vendor', 'brand', 'category', 'who_supplies']) expect(byType(type).length, type).toBeGreaterThan(0);
    expect((await pm.get(P('/projects'))).body).toEqual([]);

    await db.delete(S.dropdownOptions).where(sql`${S.dropdownOptions.type} = 'status' and ${S.dropdownOptions.value} = 'Returned'`);
    await db.delete(S.dropdownOptions).where(sql`${S.dropdownOptions.type} = 'pickup_location' and ${S.dropdownOptions.value} = 'Lowes'`);
    resetProjectsApp();
    const restarted = (await pm.get(P('/dropdown-options'))).body as S.DropdownOption[];
    expect(restarted.find((o) => o.type === 'status' && o.value === 'Returned')).toMatchObject({ color: 'red', sortOrder: 9 });
    expect(restarted.some((o) => o.type === 'pickup_location' && o.value === 'Lowes')).toBe(false);
    expect(restarted).toHaveLength(seeded.length - 1);
  });

  it('PRJ-028 (switch): the deterministic scope formatter answers featureDisabled when scope formatting is off', async () => {
    const { pm } = await people();
    const job = await newProject(pm);
    expect((await pm.post(P(`/projects/${job.id}/format-scope`)).send({ scope: '<p>Mount TV</p>' })).body).toEqual({ formatted: 'Mount TV' });
    await pm.patch(P('/settings/features')).send({ id: 'ai_scope_formatting', enabled: false });
    const off = await pm.post(P(`/projects/${job.id}/format-scope`)).send({ scope: '<p>Mount TV</p>' });
    expect(off.status).toBe(403);
    expect(off.body).toMatchObject({ code: 'featureDisabled', featureId: 'ai_scope_formatting' });
  });
});

// ============================================================================================================
describe('Platform', () => {
  it('PRJ-124: start-up schema guards only add (never drop) and keep saved settings across restarts', async () => {
    const { pm } = await people();
    for (const file of ['server/projects/dtools-import.ts', 'server/projects/feature-settings.ts']) {
      const text = fs.readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX|SCHEMA)\b/i);
      expect(text, file).not.toMatch(/\bTRUNCATE\b/i);
    }
    await pm.patch(P('/settings/features')).send({ id: 'reports', enabled: false });
    const job = await newProject(pm);
    resetProjectsApp();
    expect((await pm.get(P('/settings/features'))).body.requestedFeatures.reports).toBe(false);
    expect((await pm.get(P(`/projects/${job.id}`))).status).toBe(200);
  });

  it('PRJ-125: no path with a "backups" segment is served, inside or outside Projects', async () => {
    const { pm } = await people();
    for (const url of ['/backups/db.sql', '/backups/', P('/backups/db.sql'), P('/_root/backups/db.sql'), '/api/projects/_root/uploads/../backups/x']) {
      expect((await pm.get(url)).status, url).toBe(404);
    }
  });

  it('PRJ-115 (changed: ProTech OS is the installable app): the ProTech OS manifest and icons are linked from the page', () => {
    const manifest = JSON.parse(fs.readFileSync('client/public/manifest.webmanifest', 'utf8'));
    expect(manifest.display).toBe('standalone');
    const sizes = (manifest.icons as Array<{ sizes: string; src: string }>).map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
    for (const icon of manifest.icons as Array<{ src: string }>) expect(fs.existsSync(path.join('client/public', icon.src.replace(/^\//, ''))), icon.src).toBe(true);
    expect(fs.readFileSync('client/index.html', 'utf8')).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
  });
});
