// Projects (the Replit "ProTech Projects" materials checklist) inside ProTech OS: one test per feature in
// docs/features/projects.md that no ported test already asserted (see "Feature → test map" there).
// Everything runs through ProTech OS (the bridge at /api/projects, ProTech OS sign-in and roles) on the test
// database. Outside services are never called: fetch is replaced for the whole file and only answers
// D-Tools (fixtures) and 127.0.0.1 (the Inventory module's private receiver); any other host throws. Claude
// (the AI checklist and manual identification, cut list A11) is a fake client (setProjectsClaude). Google Calendar is not connected in ProTech OS, so it is never reached either.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../server/proposals/anthropic-policy', () => ({ anthropicEnabled: () => true }));
import request from 'supertest';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens, callTool } from './projects/bot-tools';
import { customers, projects as coreProjects, products, users } from '@shared/schema';
import * as S from '@shared/schema/projects';
import { folders as invFolders, items as invItems, locations as invLocations } from '@shared/schema/inventory';
import { resetProjectsApp } from '../../server/projects';
import { setProjectsClaude, type ProjectsClaudeMessage } from '../../server/projects/claude';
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

/** A fake Claude: records each call and answers with aiAnswer's text, as a finished message. */
function fakeClaude() {
  return {
    async send(params: { model: string; system?: unknown; messages: Array<{ content: unknown }> }) {
      const system = Array.isArray(params.system) ? (params.system as Array<{ text: string }>).map((b) => b.text).join('') : String(params.system ?? '');
      const call = { model: params.model, system, user: String(params.messages[0]?.content ?? '') };
      aiCalls.push(call);
      const text = await aiAnswer(call);
      return {
        id: 'msg_fake', type: 'message', role: 'assistant', model: params.model, stop_reason: 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text, citations: null }], usage: { input_tokens: 10, output_tokens: 10 },
      } as unknown as ProjectsClaudeMessage;
    },
  };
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
  setProjectsClaude(fakeClaude() as never);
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
    throw new Error(`Test refused an outbound request to ${url.hostname}`);
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  setProjectsClaude(null);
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
  // Only the D-Tools fixture may ever be reached.
  expect(outbound.filter((h) => !h.startsWith('dtcloudapi.d-tools.cloud/'))).toEqual([]);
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
    // Admin/Manager: delete project (the CSV / Excel imports were removed, cut list A10).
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
  it('PRJ-008: feature switches and package sync are audited; only the app admin reads the log', async () => {
    const { pm, va, ed } = await people();
    expect((await pm.patch(P('/settings/features')).send({ id: 'exports', enabled: false })).status).toBe(200);
    expect((await pm.patch(P('/settings/package-sync')).send({ enabled: true })).status).toBe(200); // off by default
    // D-51: the D-Tools auto-import switch and the scope refresh from D-Tools are gone (410), so nothing is audited.
    expect((await pm.patch(P('/admin/dtools/import/settings')).send({ enabled: false })).status).toBe(410);

    const log = await pm.get(P('/admin/audit'));
    expect(log.status).toBe(200);
    const rows = log.body as Array<{ action: string; actorName: string; details: string }>;
    expect(rows.map((r) => r.action).sort()).toEqual(['feature_toggle', 'feature_toggle']);
    expect(rows.every((r) => r.actorName === 'Pat Manager')).toBe(true);
    expect(rows.map((r) => r.details)).toEqual(expect.arrayContaining([
      "Changed feature 'exports' from 'true' to 'false'",
      "Changed feature 'package_sync' from 'false' to 'true'",
    ]));
    expect((await va.get(P('/admin/audit'))).status).toBe(403);
    expect((await ed.get(P('/admin/audit'))).status).toBe(403);
  });
});

// ============================================================================================================
describe('Projects', () => {
  it('PRJ-009: the list is newest-updated first with live counts that skip Returned and dropped rows', async () => {
    const { admin } = await people();
    const a = await newProject(admin, { name: 'Counts A' });
    await newItem(admin, a.id, { itemName: 'Staged Amp', qtyRequired: 2, costPerUnit: '10', inBinReady: 'Yes', installed: 'Yes' });
    await newItem(admin, a.id, { itemName: 'Unstaged Cable', qtyRequired: 1, costPerUnit: '5', inBinReady: 'No' });
    await newItem(admin, a.id, { itemName: 'Couriered TV', qtyRequired: 1, costPerUnit: '100', lastUpdatedStatus1: 'Couriered', inBinReady: 'N/A' });
    await newItem(admin, a.id, { itemName: 'Returned Mount', qtyRequired: 1, costPerUnit: '50', lastUpdatedStatus1: 'Returned', inBinReady: 'No' });
    await newItem(admin, a.id, { itemName: 'Dropped Line', qtyRequired: 0, costPerUnit: '70', lastUpdatedStatus1: 'Not Ordered' });
    await db.update(S.items).set({ testedProvisioned: 'Yes' }).where(eq(S.items.itemName, 'Staged Amp'));
    await new Promise((r) => setTimeout(r, 20));
    const b = await newProject(admin, { name: 'Counts B' });

    let list = (await admin.get(P('/projects'))).body as S.ProjectWithStats[];
    expect(list.map((p) => p.name)).toEqual(['Counts B', 'Counts A']);
    expect(list.find((p) => p.id === a.id)).toMatchObject({
      totalItems: 3, missingItems: 1, unaccountedItems: 1, readyItems: 1, installedItems: 1, testedItems: 1,
      totalCost: 125, percentReady: 33, percentComplete: 33,
    });
    expect(list.find((p) => p.id === b.id)).toMatchObject({ totalItems: 0, totalCost: 0, percentReady: 0, percentComplete: 0 });
    await admin.patch(P(`/projects/${a.id}`)).send({ notes: 'touched' });
    list = (await admin.get(P('/projects'))).body;
    expect(list.map((p) => p.name)).toEqual(['Counts A', 'Counts B']);
    // The single-project read carries the same counts.
    expect((await admin.get(P(`/projects/${a.id}`))).body).toMatchObject({ totalItems: 3, totalCost: 125 });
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
    const { admin } = await people();
    const original = await newProject(admin, {
      name: 'Smith Residence', clientName: 'Jordan Smith', clientPhone: '555-0101', clientEmail: 'j@example.invalid', siteAddress: '12 Oak Lane',
      notes: 'Gate code 1234', scopeOfWork: 'Wire the den', projectDate: '2026-11-01', companyCamUrl: 'https://app.companycam.com/projects/9',
      wifiCurrentName: 'Smith-Net', wifiCurrentPassword: 'TEST-PW-1',
    });
    await admin.patch(P(`/projects/${original.id}`)).send({ status: 'Complete' });
    await db.update(S.projects).set({ dtoolsProjectId: 'dt-dup' }).where(eq(S.projects.id, original.id));
    const amp = await newItem(admin, original.id, { itemName: 'Sonos Amp', qtyRequired: 2, costPerUnit: '500', system: 'Audio & Video', location: 'Den', vendor: 'SnapAV', lastUpdatedStatus1: 'Ordered', comments: 'PO 77' });
    await db.update(S.items).set({ inventoryReservedNote: 'Available' }).where(eq(S.items.id, amp.id));

    const copy = await admin.post(P(`/projects/${original.id}/duplicate`)).send({ newName: 'Smith Residence (Copy)' });
    expect(copy.status).toBe(201);
    const read = (await admin.get(P(`/projects/${copy.body.id}`))).body;
    expect(read).toMatchObject({
      name: 'Smith Residence (Copy)', clientName: 'Jordan Smith', siteAddress: '12 Oak Lane', notes: 'Gate code 1234', scopeOfWork: 'Wire the den',
      projectDate: '2026-11-01', status: 'Active', clientPhone: null, clientEmail: null, companyCamUrl: null, wifiCurrentName: null,
      wifiCurrentPassword: null, dtoolsProjectId: null,
    });
    const copied = (await admin.get(P(`/projects/${copy.body.id}/items`))).body as S.Item[];
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ itemName: 'Sonos Amp', qtyRequired: 2, system: 'Audio & Video', location: 'Den', vendor: 'SnapAV', lastUpdatedStatus1: 'Ordered', comments: 'PO 77', inventoryReservedNote: null });
    expect(Number(copied[0]!.extendedCost)).toBe(1000);
    expect(copied[0]!.id).not.toBe(amp.id);
    const defaultName = await admin.post(P(`/projects/${original.id}/duplicate`)).send({});
    expect(defaultName.body.name).toBe('Copy of Project');
    expect((await admin.post(P('/projects/missing/duplicate')).send({})).status).toBe(404);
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
});

// ============================================================================================================
describe('Technician checklist (fake Claude)', () => {
  const SCOPE = 'Network\n- Mount the access point in the hall\n\nTV\n- Mount the 75" TV in the den';

  it('PRJ-029: Claude turns the scope into validated sections; inferred reasons are prefixed "Inferred:"; invalid output is refused', async () => {
    const { pm } = await people();
    const job = await newProject(pm, { scopeOfWork: SCOPE });
    aiAnswer = () => checklistJson([
      { title: 'Network', why: 'The scope lists an access point.', tasks: ['Mount the access point in the hall'] },
      { title: 'TV', why: 'TV must be secure on the wall.', whyInferred: true, tasks: ['Mount the 75" TV in the den', 'Check the mount is level'] },
    ]);
    const res = await pm.post(P(`/projects/${job.id}/technician-checklist/generate`)).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(aiCalls).toHaveLength(1);
    expect(aiCalls[0]!.model).toBe('claude-opus-5-5');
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
    // Use the application clock for both lease fixtures. The database default for
    // timestamp without time zone can differ by hours on a non-UTC test server.
    await db.insert(S.technicianChecklists).values({ projectId: pending.id, sections: [], sourceScope: SCOPE, sourceHash: 'x', status: 'pending', generationVersion: 'v1', updatedAt: new Date() });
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

  // PRJ-032 removed (D-51): the D-Tools import that gave each imported project a checklist no longer runs.
});

// ============================================================================================================
describe('Project documents', () => {
  it('keeps restricted libraries off shared lists, verifies scopes even by ID and preserves original bytes on rename', async () => {
    const { admin, pm } = await people();
    const { id } = await newProject(pm);
    const url = P('/projects/'+id+'/documents');
    const postFile = (name:string, category:string, displayName:string) =>
      admin.post(url).field('category',category).field('displayName',displayName).attach('file',PDF,name);
    for (const file of ['Daily_Project_Report_2026-12-10.pdf','Sonos user manual.pdf','Rack Spec Rev 1.pdf',
      'KARRAY_TV2.1_RUMBLE_KZ14_4575.pdf','TV 2.1 RUBLE SUB.pdf','TV 2.1 Rombo Sub.pdf']) {
      expect((await postFile(file,'Other','Room drawings.pdf')).status,file).toBe(400);
    }
    const title = 'K-array TV 2.1 - Quote 4575 rev 3 - KZ14.pdf';
    expect((await pm.post(url).field('category','Vendor Quote').attach('file',PDF,title)).status).toBe(403);
    const quote = await postFile('TV 2.1 RUBLE SUB.pdf','Vendor Quote',title);
    expect(quote.status,JSON.stringify(quote.body)).toBe(201);
    const rack = await postFile('Rack Spec.pdf','Rack Design','Theater rack design rev 2.pdf');
    expect(rack.status).toBe(201);
    const [source] = await db.insert(S.projectDocuments).values({projectId:id,fileName:'Visit archive.pdf',category:'Report Source',mimeType:'application/pdf',fileSize:12,storageKey:'sample-source'}).returning();
    expect((await admin.get(url)).body).toEqual([]);
    expect((await admin.get(P('/projects/'+id))).body).not.toHaveProperty('originalProposalDocumentId');
    const library = P('/file-library');
    const pathFor = (id:string) => P('/project-documents/'+id);
    for(const [category,key] of [['Vendor Quote',quote.body.id],['Report Source',source.id]]) {
      expect((await admin.get(library).query({category})).body).toMatchObject([{id:key}]);
      expect((await pm.get(library).query({category})).status).toBe(403);
      expect((await pm.get(pathFor(key)+'/file')).status).toBe(404);
      expect((await pm.delete(pathFor(key))).status).toBe(404);
    }
    expect((await admin.delete(pathFor(source.id))).status).toBe(403);
    const {mint}=await botTokens('Office','admin');
    const restricted=await mint(['projects:write']);
    const authorized=await mint(['projects:write','purchasing:read']);
    expect((await callTool(restricted,'download_project_document',{id:quote.body.id})).isError).toBe(true);
    expect((await callTool(authorized,'list_file_library',{category:'Report Source'})).isError).toBe(true);
    expect((await callTool(authorized,'list_file_library',{category:'Vendor Quote'})).json).toMatchObject({total:1,data:[{fileName:title}]});
    const rename={id:quote.body.id,body:{displayName:'K-array TV 2.1 quote 4575 rev 3',expectedFileName:title}};
    const renamed=await callTool(authorized,'rename_project_document',rename);
    expect(renamed.json,renamed.text).toMatchObject({fileName:rename.body.displayName+'.pdf'});
    expect((await callTool(authorized,'rename_project_document',rename)).isError).toBe(true);
    const saved=await db.select().from(S.projectDocuments).where(eq(S.projectDocuments.id,quote.body.id));
    expect(saved[0]).toMatchObject({storageKey:quote.body.storageKey,originalFileName:'TV 2.1 RUBLE SUB.pdf'});
    expect((await admin.get(pathFor(quote.body.id)+'/file')).body).toEqual(PDF);
    const scan=await postFile('Scan001.pdf','Other','Kitchen layout.pdf');
    expect(scan.status).toBe(201);
    for (const displayName of ['../other.pdf','user manual.pdf','field report.pdf','Kitchen.xlsx','Vendor quote.pdf'])
      expect((await admin.patch(pathFor(scan.body.id)).send({displayName,expectedFileName:'Kitchen layout.pdf'})).status).toBe(400);
    expect((await pm.patch(pathFor(scan.body.id)).send({displayName:'Kitchen elevations',expectedFileName:'Kitchen layout.pdf'})).body.fileName).toBe('Kitchen elevations.pdf');
  });

  it('PRJ-035: project uploads record the uploader and restrict proposal uploads to OS administrators', async () => {
    const { admin, pm, va, ed } = await people();
    const job = await newProject(pm);
    const url = P(`/projects/${job.id}/documents`);
    expect((await pm.post(url).field('category', 'Proposal').attach('file', PDF, 'Priced.pdf')).status).toBe(403);
    expect((await ed.post(url).field('category', 'Other').attach('file', PDF, 'Signed_PROPOSAL_v2.pdf')).status).toBe(403);
    const up = await admin.post(url).field('category', 'Proposal').attach('file', PDF, 'Proposal v2.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body).toMatchObject({ fileName: 'Proposal v2.pdf', category: 'Proposal', mimeType: 'application/pdf', fileSize: PDF.length, uploadedByName: 'Ada Admin' });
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
    expect(category.body.message).toBe('Choose a document category or a project file library.');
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

  it('keeps original proposals private across project details, listings, known links, mutations and MCP', async () => {
    const { admin, ed, pm, va } = await people();
    const { id } = await newProject(pm);
    const job = P(`/projects/${id}`);
    const add = async (name: string, category: string) => {
      const up = await admin.post(job + '/documents').field('category', category).attach('file', PDF, name);
      expect(up.status).toBe(201);
      return up.body.id as string;
    };
    const original = await add('Sample-P100-Q210-v5-signed-COPY.pdf', 'Other');
    const other = await add('Project v4.pdf', 'Proposal');
    const plan = await add('P-100 Q-210 Equipment by room.pdf', 'Other');
    const file = P(`/project-documents/${original}`);
    for (const user of [admin, ed, pm, va]) {
      expect((await user.get(job + '/documents')).body.map((d: S.ProjectDocument) => d.id)).toEqual([plan]);
      if (user === admin) continue;
      expect((await user.get(job)).body).not.toHaveProperty('originalProposalDocumentId');
      expect((await user.get(file + '/file')).status).toBe(404);
      expect((await user.get(file + '/file?download=1')).status).toBe(404);
      expect((await user.get(P(`/project-documents/${other}/file`))).status).toBe(404);
      expect([403, 404]).toContain((await user.delete(file)).status);
    }
    expect((await admin.get(job)).body.originalProposalDocumentId).toBe(original);
    const originalFile = await admin.get(file + '/file');
    expect(originalFile.headers['cache-control']).toContain('no-store');
    expect(originalFile.body).toEqual(PDF);

    const token = await (await botTokens()).mint(['projects:read', 'projects:write']);
    expect((await callTool(token, 'get_project', { id })).json).not.toHaveProperty('originalProposalDocumentId');
    expect((await callTool(token, 'list_project_documents', { id })).json).toMatchObject({ total: 1, data: [{ id: plan }] });
    expect((await callTool(token, 'download_project_document', { id: original })).isError).toBe(true);
    expect((await callTool(token, 'upload_project_document', {
      id, body: { category: 'Other' }, file: { fileName: 'Customer-quote.pdf', data: PDF.toString('base64') },
    })).isError).toBe(true);
    const adminToken = await (await botTokens('Owner', 'admin')).mint(['projects:read']);
    expect((await callTool(adminToken, 'get_project', { id })).json.originalProposalDocumentId).toBe(original);
    expect((await callTool(adminToken, 'download_project_document', { id: original })).json.data).toBe(PDF.toString('base64'));
    await add('Another signed version.pdf', 'Proposal');
    expect((await admin.get(job)).body).not.toHaveProperty('originalProposalDocumentId');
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

  it('restricts prices and price history to OS administrators across reads, writes, and copies', async () => {
    const { admin, pm, va, ed } = await people();
    const job = await newProject(admin);
    const line = await newItem(admin, job.id, {
      itemName: 'Test receiver', brand: 'Example', modelPartSku: 'RX-42', qtyRequired: 2, costPerUnit: '310.15', discount: '1',
    });
    const itemUrl = P(`/items/${line.id}`);
    const projectUrl = P(`/projects/${job.id}`);
    await db.insert(products).values({
      brand: 'Example', name: 'Test receiver', partNumber: 'RX-42', msrpCents: 49000,
      unitCostCents: 29399, unitPriceCents: 41900,
    });
    await admin.patch(itemUrl).send({ costPerUnit: '311.15' }).expect(200);
    const detail = await admin.get(itemUrl).expect(200);
    expect(detail.body).toMatchObject({ msrpCents: 49000, ourCostCents: 29399, costPerUnit: '311.15' });
    expect((await admin.get(itemUrl + '/activity')).text).toContain('costPerUnit');
    for (const viewer of [pm, va, ed]) {
      for (const url of [P('/projects'), projectUrl, projectUrl + '/items', itemUrl, itemUrl + '/activity']) {
        const read = await viewer.get(url).expect(200);
        expect(read.text).not.toMatch(/costPerUnit|discount|extendedCost|totalCost|msrpCents|ourCostCents|310\.15|311\.15/);
      }
    }
    for (const key of ['costPerUnit', 'discount', 'ourCostCents', 'msrpCents']) {
      await pm.patch(itemUrl).send({ [key]: '100' }).expect(403);
      await ed.post(projectUrl + '/items').send({ itemName: 'Test', [key]: '100' }).expect(403);
    }
    const edited = await ed.patch(itemUrl).send({ qtyRequired: 3 }).expect(200);
    expect(edited.text).not.toMatch(/costPerUnit|discount|extendedCost/);
    expect(await itemRow(line.id)).toMatchObject({ costPerUnit: '311.15', discount: '1.00', extendedCost: '932.45' });
    const duplicate = await pm.post(itemUrl + '/duplicate').send({}).expect(201);
    expect(duplicate.text).not.toMatch(/costPerUnit|discount|extendedCost/);
    await db.insert(products).values({ brand: 'Example', name: 'Different product', model: 'RX-42', msrpCents: 40000 });
    expect((await admin.get(itemUrl)).body).toMatchObject({ msrpCents: null, ourCostCents: null });
  });

  it('prefers the linked signed line over current prices and reads archived dollar amounts as cents', async () => {
    const { admin } = await people();
    const [customer] = await db.insert(customers).values({ displayName: 'Test' }).returning();
    const [job] = await db.insert(coreProjects).values({ customerId: customer!.id, name: 'Test' }).returning();
    const [materials] = await db.insert(S.projects).values({ name: 'Test', coreProjectId: job!.id }).returning();
    const source = randomUUID();
    const [converted] = await db.insert(S.projects).values({ name: 'Other', dtoolsProjectId: source }).returning();
    const product = { itemName: 'Amp', modelPartSku: 'A1', brand: 'Example', qtyRequired: 1, costPerUnit: '500' };
    const line = await newItem(admin, materials!.id, product);
    const other = await newItem(admin, converted!.id, product);
    await db.insert(products).values({ name: 'Amp', brand: 'Example', partNumber: 'A1', msrpCents: 47000, unitCostCents: 30100 });
    const signed = JSON.stringify({ lines: [{ id: 'amp', msrpCents: 45000, costCents: 32100, priceCents: 41200 }] });
    await db.execute(sql`insert into proposals.tenants(id,name,company,created_at,updated_at) values ('t','Test','{}','now','now')`);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values ('c','t','Test',1,'now','now')`);
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values ('o','t','c','Test','won',1,'now','now')`);
    await db.execute(sql`insert into proposals.quotes(id,tenant_id,opportunity_id,number,version,status,expires_on,content,rev,created_at,updated_at)
      values ('q','t','o','Q',1,'accepted','','{}',1,'now','now')`);
    await db.execute(sql`insert into proposals.projects(id,tenant_id,number,name,client_id,opportunity_id,quote_id,status,accepted,bom,
      contract_cents,base_contract_cents,payment_schedule,contract_quote,rev,core_project_id,created_at,updated_at)
      values ('p','t','P','Test','c','o','q','planning','{}','[]',41200,41200,'[]',${signed},1,${job!.id},'now','now')`);
    await db.execute(sql`insert into proposals.job_handoffs(project_id,tenant_id,quote_id,core_project_id,materials_project_id,created_at)
      values ('p','t','q',${job!.id},${materials!.id},'now')`);
    await db.execute(sql`insert into core.engineering_material_links(quote_id,line_id,item_id) values ('q','amp',${line.id})`);
    expect((await admin.get(P('/items/' + line.id))).body).toMatchObject({ msrpCents: 45000, ourCostCents: 32100 });

    const { resetEnvCache } = await import('../../server/env');
    const { seal } = await import('../../server/lib/seal');
    vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 17).toString('base64'));
    resetEnvCache();
    try {
      const sealed = seal({ id: source, items: [{
        type: 'Product', brand: 'Example', partNumber: 'A1', quantity: 1, msrp: 511.95, unitPrice: 481, unitCost: 340.55,
      }] });
      await db.execute(sql`insert into core.dt_sync_runs(id,actor,status) values(1,'test','complete')`);
      await db.execute(sql`insert into core.dt_sync_records(kind,source_id,run_id,sealed,outcome)
        values ('project',${source},1,${sealed},'unchanged')`);
      expect((await admin.get(P('/items/' + other.id))).body).toMatchObject({ msrpCents: 51195, ourCostCents: 34055 });
    } finally {
      vi.unstubAllEnvs();
      resetEnvCache();
    }
  });

  it('PRJ-052: extended cost = qty × cost − discount, recomputed on every save; money inputs drop $ and commas', async () => {
    const { admin } = await people();
    const job = await newProject(admin);
    const made = await newItem(admin, job.id, { itemName: 'Display', qtyRequired: 2, costPerUnit: '$1,250.50' });
    expect(Number(made.costPerUnit)).toBe(1250.5);
    expect(Number(made.extendedCost)).toBe(2501);
    const discounted = (await admin.patch(P(`/items/${made.id}`)).send({ discount: '$1.50' })).body;
    expect(Number(discounted.discount)).toBe(1.5);
    expect(Number(discounted.extendedCost)).toBe(2499.5);
    const more = (await admin.patch(P(`/items/${made.id}`)).send({ qtyRequired: 3 })).body;
    expect(Number(more.extendedCost)).toBe(3750);
    expect((await admin.patch(P(`/items/${made.id}`)).send({ costPerUnit: '-5' })).status).toBe(400);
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
    const { admin } = await people();
    const job = await newProject(admin);
    const line = await newItem(admin, job.id, {
      itemName: 'Sonos Amp', qtyRequired: 2, qtyOrdered: 2, costPerUnit: '499', system: 'Audio & Video', location: 'Den', vendor: 'SnapAV',
      lastUpdatedStatus1: 'Ordered', inBinReady: 'No', installLocation: 'Rack', serialMacIp: 'SN1', comments: 'PO 77',
    });
    await db.update(S.items).set({ inventoryReservedNote: 'Available', modelPartSku: 'AMPG1' }).where(eq(S.items.id, line.id));
    const dup = await admin.post(P(`/items/${line.id}/duplicate`)).send({});
    expect(dup.status).toBe(201);
    const original = await itemRow(line.id);
    const copy = await itemRow(dup.body.id);
    const { id: _a, createdAt: _b, updatedAt: _c, inventoryReservedNote: noteA, updatedByUserId: _d, ...fieldsA } = original;
    const { id: _e, createdAt: _f, updatedAt: _g, inventoryReservedNote: noteB, updatedByUserId: _h, ...fieldsB } = copy;
    expect(fieldsB).toEqual(fieldsA);
    expect(noteA).toBe('Available');
    expect(noteB).toBeNull();
    expect((await admin.post(P('/items/missing/duplicate')).send({})).status).toBe(404);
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
  it('PRJ-066..070 removed (cut list A10): the CSV and Excel job imports are gone and create no job', async () => {
    const { pm } = await people();
    const csv = await pm.post(P('/import/csv')).attach('file', Buffer.from('Item Name,Quantity\nAmp,1\n'), 'export.csv');
    expect(csv.status).not.toBe(200);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Item Name'], ['Sonos Arc']]), 'Davis Home');
    const excel = await pm.post(P('/import/excel')).attach('file', XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer, 'jobs.xlsx');
    expect(excel.status).not.toBe(200);
    expect(await db.select().from(S.projects)).toEqual([]);
  });

  it('PRJ-073/074: Excel and CSV exports have the 30 administrator columns and every item, dropped rows included', async () => {
    const { admin, va } = await people();
    const job = await newProject(admin, { name: 'Export job' });
    await newItem(admin, job.id, { itemName: 'Sonos Amp', qtyRequired: 2, costPerUnit: '500', system: 'Audio & Video' });
    await newItem(admin, job.id, { itemName: 'Dropped Line', qtyRequired: 0, lastUpdatedStatus1: 'Not Ordered' });
    const xlsx = await admin.get(P(`/projects/${job.id}/export/excel`)).buffer(true).parse((res, cb) => {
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

    const csv = await admin.get(P(`/projects/${job.id}/export/csv`));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    const lines = csv.text.trim().split('\n');
    expect(lines[0]!.split(',')).toHaveLength(30);
    expect(lines[0]).toMatch(/^Group,System,Item Type,Item Name,Qty Required/);
    expect(lines).toHaveLength(3);

    const publicCsv = await va.get(P(`/projects/${job.id}/export/csv`));
    expect(publicCsv.status).toBe(200);
    expect(publicCsv.text).toContain('Qty From Inventory');
    expect(publicCsv.text).toContain('Sonos Amp');
    expect(publicCsv.text).not.toMatch(/Cost|500|1000/);
    const publicExcel = await va.get(P(`/projects/${job.id}/export/excel`)).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    const publicBook = XLSX.read(publicExcel.body);
    const contents = XLSX.utils.sheet_to_csv(publicBook.Sheets['Export job']!);
    expect(contents).toContain('Sonos Amp');
    expect(contents).not.toMatch(/Cost|500|1000/);
  });
});

// ============================================================================================================
describe('D-Tools (removed, D-51)', () => {
  it('PRJ-076..087 removed: the picker, import, auto-import, Sync now, merge, reconcile and scope refresh answer 410; no job; scope is edited here', async () => {
    const { pm } = await people();
    process.env.DTOOLS_API_KEY = 'fixture-key';
    const [linked] = await db.insert(S.projects).values({ name: 'Linked job', dtoolsProjectId: 'dt-gone', scopeOfWork: 'Old', status: 'Active' }).returning();
    for (const [method, path] of [
      ['get', '/dtools/projects'], ['post', '/dtools/import'], ['patch', '/admin/dtools/import/settings'], ['post', '/admin/dtools/import/run'],
      ['post', `/projects/${linked!.id}/refresh-scope-from-dtools`], ['post', `/projects/${linked!.id}/dtools-merge`], ['post', `/projects/${linked!.id}/dtools-diff/reconcile`],
    ] as const) {
      const res = await (pm as any)[method](P(path)).send({ enabled: true, dtoolsProjectIds: ['dt-gone'] });
      expect(res.status, `${method} ${path}`).toBe(410);
      expect(res.body.code).toBe('dtools_removed');
    }
    expect(outbound).toEqual([]); // D-Tools is never called
    expect(listJobs().some((j) => j.name === 'projects-dtools-import')).toBe(false);
    // The read-only status stays; the scope of an imported project is now edited in ProTech OS.
    expect((await pm.get(P('/dtools/status'))).body).toEqual({ configured: true });
    const edited = await pm.patch(P(`/projects/${linked!.id}`)).send({ scopeOfWork: 'New scope' });
    expect(edited.status).toBe(200);
    expect((await pm.get(P(`/projects/${linked!.id}`))).body).toMatchObject({ scopeOfWork: 'New scope', dtoolsProjectId: 'dt-gone' });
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
    expect(aiCalls.every((c) => c.model === 'claude-opus-5-5' && c.user.includes('0: Sonos Amp (Part#: AMPG1US1) [Audio]') && !c.user.includes('Programming'))).toBe(true);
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
