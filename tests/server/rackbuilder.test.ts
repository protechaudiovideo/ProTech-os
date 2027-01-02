// Rack Builder, rebuilt small (D-42, plan 5.10; docs/features/rack-builder.md). Rules (totals, the three checks,
// auto-arrange), the QR code, and the API: jobs and linking, autosave and history, lock for install, print (3 pages,
// no prices on the technician copy), the device list and the bot tools. Nothing here reaches an outside host.
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PDFParse } from 'pdf-parse';
import { eq, sql } from 'drizzle-orm';
import { queueRackDraft, retryRackDrafts } from '../../server/rackbuilder/lib/acceptance';
import { ensureSeeded } from '../../server/rackbuilder';
import { emitProposalAccepted } from '../../server/proposals/os/accepted';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { setStorage, type FileStorage } from '../../server/platform/files';
import { listJobs } from '../../server/platform/jobs';
import { visibleTools } from '../../server/platform/mcp';
import { customers, projects as coreProjects, properties } from '@shared/schema';
import { items as jobItems, projects as fieldJobs } from '@shared/schema/projects';
import { projectRacks, projects as rackProjects, rackVersions } from '@shared/schema/rackbuilder';
import {
  autoArrange, rackChecks, rackTotals, DEFAULT_SETTINGS, firstFree, type DeviceSpec, type RackDoc,
} from '@shared/rackbuilder-rules';
import { qrMatrix } from '../../server/rackbuilder/lib/qr';
import { matchDevice } from '../../server/rackbuilder/lib/job-link';
import { roleFor } from '../../server/rackbuilder/lib/auth';

const API = '/api/rackbuilder';

// ---------------------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------------------
const spec = (id: string, o: Partial<DeviceSpec> = {}): DeviceSpec => ({
  id, manufacturer: 'Brand', model: id, category: 'source', ru: 1, width: 'full', depthIn: 12, weightLb: 5, watts: 10,
  btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, outletCount: null, ...o,
});
const rack = (heightU: number, devices: RackDoc['devices'], depthIn = 20): RackDoc =>
  ({ version: 1, rack: { id: 'r', name: 'Main', heightU, depthIn, type: 'floor' }, devices });
const put = (id: string, modelId: string, uBottom: number, side?: 'left' | 'right') => ({ id, modelId, name: modelId, uBottom, ...(side ? { side } : {}) });
const specMap = (...s: DeviceSpec[]) => new Map(s.map((d) => [d.id, d]));

describe('totals (RCK-114)', () => {
  it('counts RU used/free, watts, BTU (×3.412 unless set), weight, PoE used/budget and outlets; unknowns are not zero', () => {
    const specs = specMap(
      spec('amp', { ru: 2, watts: 100, weightLb: 30 }),
      spec('sw', { watts: 50, btuOverride: 500, poeBudgetW: 120, networkPorts: 24 }),
      spec('ap', { ru: 1, width: 'half', watts: null, weightLb: null, poeDrawW: 13 }),
      spec('pdu', { outletCount: 8, watts: 0 }),
    );
    const t = rackTotals(rack(12, [put('1', 'amp', 1), put('2', 'sw', 4), put('3', 'ap', 6, 'left'), put('4', 'ap', 6, 'right'), put('5', 'pdu', 12)]), specs);
    expect(t).toMatchObject({ heightU: 12, ruUsed: 5, ruFree: 7, watts: 150, btu: Math.round(100 * 3.412141633 + 500), weightLb: 40,
      poeUsedW: 26, poeBudgetW: 120, outlets: 8, unknown: { ru: 0, watts: 2, weight: 2 }, deviceCount: 5 });
  });
});

describe('the three checks (RCK-115)', () => {
  it('fits: bounds, overlap, depth, unknown RU and half-width sides', () => {
    const specs = specMap(spec('a', { ru: 2 }), spec('deep', { depthIn: 30 }), spec('noru', { ru: null }), spec('half', { width: 'half' }));
    const [fits] = rackChecks(rack(4, [put('1', 'a', 4), put('2', 'a', 1), put('3', 'a', 2), put('4', 'deep', 3), put('5', 'noru', 3),
      put('6', 'half', 3)]), specs);
    expect(fits!.ok).toBe(false);
    const text = fits!.problems.map((p) => p.message).join('\n');
    expect(text).toMatch(/outside the rack/);
    expect(text).toMatch(/overlap/);
    expect(text).toMatch(/30" deep; the rack is 20"/);
    expect(text).toMatch(/set its rack units/);
    expect(text).toMatch(/half-width: choose left or right/);
    const sideBySide = rackChecks(rack(4, [put('1', 'half', 1, 'left'), put('2', 'half', 1, 'right')]), specs)[0]!;
    expect(sideBySide.ok).toBe(true);
  });
  it('vent above amps: the gap must be open or a vent/blank panel; amps at the very top have no room', () => {
    const specs = specMap(spec('amp', { category: 'amplification', ru: 2 }), spec('box'), spec('vent', { category: 'accessories', model: 'Vent panel 1U' }));
    const check = (devices: RackDoc['devices'], settings = DEFAULT_SETTINGS) => rackChecks(rack(8, devices), specs, settings)[1]!;
    expect(check([put('a', 'amp', 1)]).ok).toBe(true);
    expect(check([put('a', 'amp', 1), put('b', 'box', 3)]).problems[0]!.placementIds).toEqual(['a', 'b']);
    expect(check([put('a', 'amp', 1), put('v', 'vent', 3), put('b', 'box', 4)]).ok).toBe(true);
    expect(check([put('a', 'amp', 7)]).ok).toBe(false);
    expect(check([put('a', 'amp', 1), put('b', 'box', 4)], { ...DEFAULT_SETTINGS, ventGapU: 2 }).ok).toBe(false);
  });
  it('heavy gear low: one threshold (30 lb by default) for the lower half', () => {
    const specs = specMap(spec('heavy', { weightLb: 30, ru: 2 }), spec('light', { weightLb: 29 }));
    expect(rackChecks(rack(12, [put('h', 'heavy', 5)]), specs)[2]!.ok).toBe(true); // top U6 = half of 12
    expect(rackChecks(rack(12, [put('h', 'heavy', 6)]), specs)[2]!.ok).toBe(false);
    expect(rackChecks(rack(12, [put('l', 'light', 12)]), specs)[2]!.ok).toBe(true);
    expect(rackChecks(rack(12, [put('l', 'light', 12)]), specs, { ventGapU: 1, heavyThresholdLb: 20 })[2]!.ok).toBe(false);
  });
});

describe('auto-arrange (RCK-116)', () => {
  const specs = specMap(
    spec('ups', { category: 'power', ru: 2, weightLb: 50 }),
    spec('amp', { category: 'amplification', ru: 2, weightLb: 25 }),
    spec('rx', { category: 'source', ru: 1, weightLb: 8 }),
    spec('ctrl', { category: 'control', ru: 1 }),
    spec('sw', { category: 'networking', ru: 1 }),
    spec('patch', { category: 'patch panel', ru: 1 }),
    spec('noru', { ru: null }),
    spec('blank', { category: 'accessories', model: 'Blank 1U' }),
  );
  const input = rack(12, [put('5', 'sw', 1), put('1', 'rx', 1), put('2', 'amp', 1), put('3', 'ups', 1), put('4', 'ctrl', 1), put('6', 'patch', 1), put('7', 'noru', 1)]);
  it('power bottom, amps with a 1U vent above, then the rest and control, network and patch at the top; deterministic', () => {
    const out = autoArrange(input, specs);
    const at = Object.fromEntries(out.devices.map((d) => [d.modelId, d.uBottom]));
    expect(at).toMatchObject({ ups: 1, amp: 3, rx: 6, ctrl: 8, patch: 12, sw: 10 });
    expect(out.devices.filter(p => p.name.includes('SR-VENT-1U')).map(p => p.uBottom)).toEqual([5, 9, 11]);
    expect(out.devices.find(p => p.name.includes('ProTech'))?.uBottom).toBe(7);
    expect(out.unplaced).toEqual([{ placement: input.devices[6], reason: 'Rack units not set' }]);
    expect(rackChecks({ ...input, devices: out.devices }, specs).every((c) => c.key === 'fits' ? true : c.ok)).toBe(true);
    // Same input in another order: same rack.
    const again = autoArrange({ ...input, devices: [...input.devices].reverse() }, specs);
    expect(again.devices).toEqual(out.devices);
  });
  it('fills only unreserved U with blank panels when asked, and reports what does not fit', () => {
    const roomy = rack(24, input.devices);
    const out = autoArrange(roomy, specs, DEFAULT_SETTINGS, { blank: specs.get('blank') });
    expect(out.devices.some(p => p.modelId === 'blank')).toBe(true);
    expect(rackTotals({ ...roomy, devices: out.devices }, specs).expansion).toEqual({ requiredU: 5, availableU: 5, ok: true });
    const tiny = autoArrange(rack(3, [put('a', 'ups', 1), put('b', 'amp', 1)]), specs, { ...DEFAULT_SETTINGS, brandPanel: false });
    expect(tiny.unplaced.map((u) => u.reason)).toEqual(['No room left in the rack']);
    expect(firstFree(rack(3, tiny.devices), specs, specs.get('rx')!)).toEqual({ uBottom: 3 });
  });
});

describe('QR codes on the labels (RCK-119)', () => {
  it('decode back to the link with a real reader (zxing), short and long', () => {
    const require = createRequire(import.meta.url);
    const ZX = require('html5-qrcode/third_party/zxing-js.umd.js');
    for (const text of ['https://os.protech.example/rack-builder/jobs/7b1f0c1e-0000-4000-8000-000000000001', `https://x.example/${'a'.repeat(300)}`]) {
      const m = qrMatrix(text);
      const scale = 3, quiet = 4, n = (m.length + quiet * 2) * scale;
      const lum = new Uint8ClampedArray(n * n).fill(255);
      m.forEach((row, y) => row.forEach((dark, x) => {
        if (dark) for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) lum[((y + quiet) * scale + dy) * n + (x + quiet) * scale + dx] = 0;
      }));
      const bitmap = new ZX.BinaryBitmap(new ZX.HybridBinarizer(new ZX.RGBLuminanceSource(lum, n, n)));
      expect(new ZX.QRCodeReader().decode(bitmap).getText()).toBe(text);
    }
  });
});

describe('job line matching (RCK-117)', () => {
  const catalog = [
    { id: '1', manufacturer: 'Araknis', model: 'AN-310-SW-R-16-POE', aliases: [], category: 'networking', ru: 1, archived: false, rackMountable: true },
    { id: '2', manufacturer: 'Triad', model: 'TS-PAMP8-100', aliases: ['PAMP8-100'], category: 'amplification', ru: 1, archived: false, rackMountable: true },
    { id: '3', manufacturer: 'Other', model: 'TS-PAMP8-100', aliases: [], category: 'amplification', ru: 2, archived: false, rackMountable: true },
  ];
  it('model/part number or name equals the device model or an alias; the brand breaks ties; ambiguity = no match', () => {
    expect(matchDevice({ name: 'Araknis 310 switch', brand: 'Araknis', model: 'an310swr16poe' }, catalog)?.id).toBe('1');
    expect(matchDevice({ name: 'Araknis AN-310-SW-R-16-POE', brand: 'Araknis', model: null }, catalog)?.id).toBe('1');
    expect(matchDevice({ name: 'Amp', brand: 'Triad', model: 'TS-PAMP8-100' }, catalog)?.id).toBe('2');
    expect(matchDevice({ name: 'Amp', brand: null, model: 'TS-PAMP8-100' }, catalog)).toBeNull();
    expect(matchDevice({ name: 'PAMP8-100', brand: null, model: null }, catalog)?.id).toBe('2');
    expect(matchDevice({ name: 'Speaker wire', brand: null, model: null }, catalog)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------------------
const memory = new Map<string, { data: Buffer; type: string }>();
const memoryStorage: FileStorage = {
  kind: 'local',
  async put(key, data, type) { memory.set(key, { data, type }); },
  async get(key) { return memory.get(key)?.data ?? null; },
  async delete(key) { memory.delete(key); },
};
type Agent = Awaited<ReturnType<typeof loggedIn>>;
let admin: Agent, pm: Agent, tech: Agent, va: Agent;
let adminId: string;

async function pdfText(bytes: Buffer) {
  const parser = new PDFParse({ data: bytes, isEvalSupported: false } as any);
  try { return { info: await parser.getInfo(), body: (await parser.getText()).text }; } finally { await parser.destroy(); }
}
async function device(fields: Record<string, unknown>) {
  const res = await admin.post(`${API}/devices`).send({ category: 'source', ru: 1, depthIn: 12, watts: 20, weightLb: 5, ...fields });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; manufacturer: string; model: string };
}
/** A job as the D-Tools import leaves it, and its Projects-module job with equipment lines. */
async function job(opts: { number?: string; name?: string; customer?: string; address?: string; lines?: { name: string; brand?: string; model?: string; qty: number }[] } = {}) {
  const [c] = await db.insert(customers).values({ displayName: opts.customer ?? 'Smith Residence', source: 'dtools' }).returning();
  const [p] = await db.insert(properties).values({ customerId: c!.id, address1: opts.address ?? '12 Oak Street', city: 'Bryn Mawr', state: 'PA' }).returning();
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, propertyId: p!.id, name: opts.name ?? 'Theater', number: opts.number ?? 'P-2001',
    status: 'active', dtoolsId: `dt-${Math.random()}`, priceCents: 1_000_000 }).returning();
  if (opts.lines) {
    const [fj] = await db.insert(fieldJobs).values({ name: j!.name, dtoolsProjectNumber: j!.number }).returning();
    for (const l of opts.lines) await db.insert(jobItems).values({ projectId: fj!.id, itemName: l.name, brand: l.brand, modelPartSku: l.model, qtyRequired: l.qty, itemType: 'Equipment', costPerUnit: '123.45' });
  }
  return j!;
}
/** A rack project made by the old app (before jobs): one rack, `versions` saved versions, optionally approved. */
async function legacyRack(opts: { number?: string | null; client?: string; address?: string; approved?: boolean; deviceId?: string }) {
  const [p] = await db.insert(rackProjects).values({ name: 'Old project', clientName: opts.client ?? 'Smith Residence', jobAddress: opts.address ?? '12 Oak Street, Bryn Mawr PA',
    dtoolsProjectNumber: opts.number ?? null, status: opts.approved ? 'approved' : 'design' }).returning();
  const [r] = await db.insert(projectRacks).values({ projectId: p!.id, currentVersion: 2, approvedVersion: opts.approved ? 2 : null }).returning();
  const doc = (n: number): RackDoc => ({ version: 1, rack: { id: 'legacy', name: 'Living room rack', heightU: 12, depthIn: 20, type: 'wall' },
    devices: opts.deviceId ? Array.from({ length: n }, (_, i) => ({ id: `d${i}`, modelId: opts.deviceId!, name: 'Old name', uBottom: 1 + i * 2 })) : [] });
  for (const v of [1, 2]) {
    await db.insert(rackVersions).values({ rackId: r!.id, version: v, doc: doc(v), deviceSnapshots: [], totals: {}, findings: [], unverifiedDraft: false,
      actorId: adminId, actorEmail: 'admin@protechaudiovideo.com', ...(opts.approved && v === 2 ? { approvedAt: new Date('2026-11-02T15:00:00Z'), approvedById: adminId } : {}) });
  }
  return { project: p!, rack: r! };
}

describe('Rack Builder API', () => {
  beforeAll(() => setStorage(memoryStorage));
  afterAll(() => setStorage(undefined));
  beforeEach(async () => {
    await resetDb();
    memory.clear();
    adminId = (await createUser({ email: 'admin@protechaudiovideo.com', role: 'admin', name: 'Ben Admin' })).id;
    await createUser({ email: 'pm@protechaudiovideo.com', role: 'project_manager', name: 'Mike PM' }); // rackbuilder: edit
    await createUser({ email: 'tech@protechaudiovideo.com', role: 'technician' }); // rackbuilder: view
    await createUser({ email: 'va@protechaudiovideo.com', role: 'virtual_assistant' }); // rackbuilder: none
    [admin, pm, tech, va] = await Promise.all(['admin', 'pm', 'tech', 'va'].map((n) => loggedIn(`${n}@protechaudiovideo.com`)));
  });

  describe('access (RCK-004)', () => {
    it('roles follow module levels: view looks and prints, edit builds and locks, manage unlocks and sees prices', async () => {
      expect(['none', 'view', 'edit', 'manage'].map((l) => roleFor(l as any))).toEqual([null, 'view', 'team', 'admin']);
      expect((await request(app).get(`${API}/me`)).status).toBe(401);
      expect((await va.get(`${API}/home`)).status).toBe(403);
      const j = await job();
      const created = await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 24, depthIn: 24, type: 'floor' });
      expect(created.status).toBe(201);
      const r = created.body;
      expect((await tech.get(`${API}/racks/${r.id}`)).status).toBe(200);
      expect((await tech.get(`${API}/racks/${r.id}/print.pdf`)).status).toBe(200);
      for (const [method, url, body] of [
        ['post', `${API}/jobs/${j.id}/racks`, { heightU: 6, depthIn: 16, type: 'wall' }],
        ['put', `${API}/racks/${r.id}`, { expectedVersion: 1, doc: r.doc }],
        ['post', `${API}/racks/${r.id}/lock`, { expectedVersion: 1 }],
        ['post', `${API}/devices`, { manufacturer: 'X', model: 'Y', category: 'source', ru: 1 }],
      ] as const) expect((await (tech as any)[method](url).send(body)).status, url).toBe(403);
      // Prices are business finances: the office copy is for managers only, enforced on the server.
      expect((await tech.get(`${API}/racks/${r.id}/print.pdf?copy=office`)).status).toBe(403);
      expect((await pm.get(`${API}/racks/${r.id}/print.pdf?copy=office`)).status).toBe(403);
      expect((await admin.get(`${API}/racks/${r.id}/print.pdf?copy=office`)).status).toBe(200);
      expect((await pm.put(`${API}/settings`).send({ ventGapU: 2, heavyThresholdLb: 40 })).status).toBe(403);
      const settings = { ventGapU: 2, heavyThresholdLb: 40 };
      const expected = { ...settings, reservePercent: 20, reserveMinU: 2 };
      expect((await admin.put(`${API}/settings`).send(settings)).body).toEqual(expected);
      await admin.put(`${API}/settings`).send({ ...settings, reservePercent: 19 }).expect(400);
      await admin.put(`${API}/settings`).send({ ...settings, reserveMinU: 1 }).expect(400);
      expect((await tech.get(`${API}/settings`)).body).toEqual(expected);
    });
    it('removed features answer 410 Gone and keep their data (D-42)', async () => {
      for (const [method, url] of [
        ['get', '/projects'], ['post', '/proposal-imports'], ['get', '/dtools-cloud/projects'], ['post', '/artwork/candidates'],
        ['get', '/rack-templates'], ['post', '/rack-layout/ai-preview'], ['get', '/rack-standards'], ['get', '/device-requests'],
        ['get', '/notifications'], ['post', '/racks/validate'], ['post', '/racks/7b1f0c1e-0000-4000-8000-000000000001/approve'],
        ['get', '/devices/7b1f0c1e-0000-4000-8000-000000000001/evidence'], ['post', '/assets/uploads'],
      ] as const) expect((await (admin as any)[method](`${API}${url}`).send({})).status, url).toBe(410);
    });
    it('the artwork worker job and its schedule are gone', () => {
      expect(listJobs().map((j) => j.name)).not.toContain('rackbuilder-artwork');
    });
  });

  describe('device list (RCK-064..068)', () => {
    it('8-field add by a project manager, clear 409 on a duplicate, prices only for managers, favorites first', async () => {
      const body = { manufacturer: 'Triad', model: 'TS-PAMP8-100', category: 'amplification', ru: 1, depthIn: 14, watts: 400, weightLb: 18 };
      const made = await pm.post(`${API}/devices`).send(body);
      expect(made.status).toBe(201);
      expect(made.body).not.toHaveProperty('msrp');
      const dup = await pm.post(`${API}/devices`).send(body);
      expect(dup.status).toBe(409);
      expect(dup.body.error).toBe('A device with this manufacturer and model is already in the library.');
      expect((await pm.post(`${API}/devices`).send({ ...body, model: 'Other', msrp: 999 })).status).toBe(403);
      expect((await pm.patch(`${API}/devices/${made.body.id}`).send({ ru: 2, poeBudgetW: 0, outletCount: 0, width: 'half' })).body).toMatchObject({ ru: 2, width: 'half' });
      await admin.patch(`${API}/devices/${made.body.id}`).send({ msrp: 1299 });
      expect((await admin.get(`${API}/devices/${made.body.id}`)).body.msrp).toBe(1299);
      expect((await pm.get(`${API}/devices/${made.body.id}`)).body).not.toHaveProperty('msrp');
      await pm.put(`${API}/devices/${made.body.id}/favorite`);
      const list = (await pm.get(`${API}/devices`)).body;
      expect(list[0].id).toBe(made.body.id);
      expect(list[0].favorite).toBe(true);
    });
    it('a device picture is checked, stored and shown to the team', async () => {
      const d = await device({ manufacturer: 'Sonos', model: 'Amp' });
      const sharp = (await import('sharp')).default;
      const png = await sharp({ create: { width: 40, height: 10, channels: 3, background: '#336699' } }).png().toBuffer();
      expect((await pm.put(`${API}/devices/${d.id}/image`).set('Content-Type', 'image/svg+xml').send('<svg/>')).status).toBe(400);
      const res = await pm.put(`${API}/devices/${d.id}/image`).set('Content-Type', 'image/png').send(png);
      expect(res.status).toBe(200);
      expect(res.body.artworkUrl).toMatch(/^\/api\/rackbuilder\/assets\/[0-9a-f-]+\/content$/);
      const shown = await tech.get(res.body.artworkUrl);
      expect(shown.status).toBe(200);
      expect(shown.headers['content-type']).toBe('image/png');
    });
  });

  describe('jobs and linking (RCK-117)', () => {
    it('search and history stay read-only, linking an unlinked project requires a current revision and edit access', async () => {
      const j = await job();
      const other = await job({ number: 'P-2002', name: 'Patio' });
      const sw = await device({ manufacturer: 'Araknis', model: 'AN-220-SW-R-24-POE', category: 'networking', msrp: 999, dealerCost: 500 });
      const old = await legacyRack({ number: j.number, deviceId: sw.id });
      const bot = await createUser({ email: 'rack-project@example.com', role: 'project_manager' });
      const token = async (scope: string) => (await admin.post('/api/admin/tokens')
        .send({ name: 'Project ' + scope, userId: bot.id, scopes: [scope] }).expect(201)).body.token;
      const reader = await token('rackbuilder:read'), writer = await token('rackbuilder:write');
      const call = (name: string, body: object, key = reader) => request(app).post('/api/agent/tools/' + name)
        .set('Authorization', 'Bearer ' + key).send(body);
      const listed = async () => (await call('rackbuilder_rack_list_for_job', { job: j.id, includeEquipment: true }).expect(200)).body.result;
      expect((await listed()).racks).toEqual([]);
      const search = (await call('rackbuilder_search', { q: j.number }).expect(200)).body.result;
      expect(search.jobs.items[0].id).toBe(j.id);
      expect(search.unlinked.items[0].project).toMatchObject({ id: old.project.id, revision: old.project.revision });
      const rackId = old.rack.id;
      const history = (await call('rackbuilder_rack_history', { rackId, compare: { from: 1, to: 2 } }).expect(200)).body.result;
      expect(history.history.map((v: any) => v.version)).toEqual([2, 1]);
      expect(history.before.devices).toHaveLength(1);
      expect(history.after.devices).toHaveLength(2);
      expect(history.before.technicianPdf).toContain('version=1&copy=technician');
      expect(JSON.stringify(history)).not.toMatch(/msrp|dealerCost|priceCents/);
      await call('rackbuilder_rack_history', { rackId, compare: { from: 1, to: 3 } }).expect(404);
      const link = 'rackbuilder_link_project';
      const args = { projectId: old.project.id, jobId: j.id, expectedRevision: old.project.revision };
      await call(link, args).expect(403);
      await call(link, { ...args, expectedRevision: args.expectedRevision + 1 }, writer).expect(409);
      await call(link, args, writer).expect(200);
      await call(link, args, writer).expect(409);
      await call(link, { ...args, jobId: other.id, expectedRevision: args.expectedRevision + 1 }, writer).expect(409);
      expect((await listed()).racks).toMatchObject([{ id: rackId, projectId: old.project.id }]);
      expect((await call('rackbuilder_settings', {}).expect(200)).body.result.settings)
        .toMatchObject({ ...DEFAULT_SETTINGS, reservePercent: 20, reserveMinU: 2 });
      const preview = (occupiedU: number) => call('rackbuilder_settings', { preview: { heightU: 21, occupiedU } });
      expect((await preview(17).expect(200)).body.result.expansion).toEqual({ requiredU: 5, availableU: 4, ok: false });
      expect((await preview(16).expect(200)).body.result.expansion).toEqual({ requiredU: 5, availableU: 5, ok: true });
      await preview(-1).expect(400);
      await call('rackbuilder_settings', { preview: { heightU: 21, occupiedU: 17, reservePercent: 0 } }).expect(400);
      const deviceId = sw.id;
      await call('rackbuilder_add_favorite', { deviceId }).expect(403);
      await call('rackbuilder_add_favorite', { deviceId, userId: adminId }, writer).expect(400);
      for (let i = 0; i < 2; i++) await call('rackbuilder_add_favorite', { deviceId }, writer).expect(200);
      const favorites = (await call('rackbuilder_list_devices', { deviceId, favorite: true }).expect(200)).body.result;
      expect(favorites).toMatchObject([{ id: deviceId, favorite: true }]);
      expect(JSON.stringify(favorites)).not.toMatch(/msrp|dealerCost/);
      expect((await admin.get(API + '/devices/' + deviceId)).body.favorite).toBe(false);
      const audits = await db.execute(sql`select actor_user_id from core.audit_log where action = 'tool.rackbuilder_link_project'`);
      expect(audits.rows).toEqual([{ actor_user_id: bot.id }]);
    });
    it('keeps legacy rack reads side-effect free even with matching numbers or addresses, and links explicitly through the picker', async () => {
      const theater = await job({ number: 'P-2001' });
      const lake = await job({ number: 'P-2002', name: 'Lake house', customer: 'Jones Family', address: '4 Lake Road' });
      const byNumber = await legacyRack({ number: '2001', client: 'Somebody else' });
      const byAddress = await legacyRack({ client: 'Jones Family', address: '4 Lake Road, Wayne PA' });
      const orphan = await legacyRack({ client: 'Nobody', address: '1 Nowhere' });
      const home = (await tech.get(`${API}/home`)).body;
      expect(home.jobs).toEqual([]);
      expect((await pm.get(`${API}/jobs/${theater.id}`).expect(200)).body.racks).toEqual([]);
      expect((await pm.get(`${API}/racks/${byAddress.rack.id}`).expect(200)).body.job).toBeNull();
      const [p1] = await db.select().from(rackProjects).where(eq(rackProjects.id, byNumber.project.id));
      const [p2] = await db.select().from(rackProjects).where(eq(rackProjects.id, byAddress.project.id));
      expect([p1!.coreProjectId, p2!.coreProjectId]).toEqual([null, null]);
      expect(home.unlinked.map((u: any) => u.project.id).sort()).toEqual([byNumber.project.id, byAddress.project.id, orphan.project.id].sort());
      await pm.put(`${API}/projects/${byAddress.project.id}/link`).send({ coreProjectId: lake.id }).expect(200);
      expect((await tech.put(`${API}/projects/${orphan.project.id}/link`).send({ coreProjectId: lake.id })).status).toBe(403);
      expect((await pm.put(`${API}/projects/${orphan.project.id}/link`).send({ coreProjectId: lake.id })).status).toBe(200);
      const after = (await pm.get(`${API}/home`)).body;
      expect(after.unlinked.map((u: any) => u.project.id)).toEqual([byNumber.project.id]);
      expect(after.jobs.find((g: any) => g.job.id === lake.id).racks).toHaveLength(2);
      expect((await pm.get(`${API}/home?q=jones`)).body.jobs.map((g: any) => g.job.name)).toEqual(['Lake house']);
      expect((await pm.get(`${API}/jobs?q=lake`)).body.map((j: any) => j.number)).toEqual(['P-2002']);
      const bySite = (await pm.get(`${API}/jobs`).query({ q: '4 Lake Road' }).expect(200)).body;
      expect(bySite).toMatchObject([{ id: lake.id, address: '4 Lake Road, Bryn Mawr, PA' }]);
    });
    it('carries old racks over: current layout, older versions as history, approved = "Locked for install" with who and when', async () => {
      const theater = await job({ number: 'P-2001' });
      const d = await device({ manufacturer: 'Episode', model: 'EA-AMP', category: 'amplification', ru: 2 });
      const old = await legacyRack({ number: 'P-2001', approved: true, deviceId: d.id });
      const view = (await tech.get(`${API}/racks/${old.rack.id}`)).body;
      expect(view.doc.rack).toMatchObject({ name: 'Living room rack', heightU: 12, type: 'wall', depthIn: 20 });
      expect(view.doc.devices).toHaveLength(2);
      expect(view.locked).toMatchObject({ byName: 'Ben Admin', at: '2026-11-02T15:00:00.000Z', version: 2 });
      expect(view.job).toBeNull();
      await pm.put(`${API}/projects/${old.project.id}/link`).send({ coreProjectId: theater.id }).expect(200);
      expect((await tech.get(`${API}/racks/${old.rack.id}`).expect(200)).body.job.number).toBe('P-2001');
      const history = (await tech.get(`${API}/racks/${old.rack.id}/versions`)).body;
      expect(history.map((v: any) => [v.version, v.current, !!v.lockedForInstall])).toEqual([[2, true, true], [1, false, false]]);
      expect((await tech.get(`${API}/racks/${old.rack.id}?version=1`)).body.doc.devices).toHaveLength(1);
    });
  });

  describe('autosave, history and lock (RCK-118)', () => {
    it('one person\'s saves update their version; another person starts a new one; stale saves are refused', async () => {
      const j = await job();
      const d = await device({ manufacturer: 'Control4', model: 'CORE 5', category: 'control' });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ name: 'Main rack', heightU: 24, depthIn: 24, type: 'floor' })).body;
      expect(r.version).toBe(1);
      expect(r.doc.rack).toMatchObject({ name: 'Main rack', heightU: 24 });
      const placed = { ...r.doc, devices: [{ id: 'p1', modelId: d.id, name: 'CORE 5', uBottom: 3 }] };
      const s1 = await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: placed });
      expect(s1.status).toBe(200);
      expect(s1.body.version).toBe(1);
      expect(s1.body.totals.ruUsed).toBe(1);
      const moved = { ...placed, devices: [{ ...placed.devices[0], uBottom: 5 }] };
      expect((await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: moved })).body.version).toBe(1);
      const s3 = await admin.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: { ...moved, rack: { ...moved.rack, name: 'Equipment rack' } } });
      expect(s3.body.version).toBe(2);
      const stale = await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: placed });
      expect(stale.status).toBe(409);
      expect(stale.body.error).toMatch(/Someone else changed this rack/);
      const history = (await pm.get(`${API}/racks/${r.id}/versions`)).body;
      expect(history.map((v: any) => [v.version, v.savedBy, v.name])).toEqual([[2, 'Ben Admin', 'Equipment rack'], [1, 'Mike PM', 'Main rack']]);
      const restored = await pm.post(`${API}/racks/${r.id}/restore`).send({ version: 1, expectedVersion: 2 });
      expect(restored.body).toMatchObject({ version: 3 });
      expect(restored.body.doc.rack.name).toBe('Main rack');
      expect(restored.body.doc.devices[0].uBottom).toBe(5);
    });
    it('links room endpoints and kit parts with rack ports, protects edits, prints and freezes the same schematic', async () => {
      const j = await job({lines:[
        {name:'Speaker wire',brand:'Wirepath',model:'NST-162-1000-BLK',qty:1},
        {name:'HDMI balun kit',brand:'Binary',model:'B-540-EXT-70-SLIM',qty:1},
        {name:'OLED TV',brand:'LG',model:'OLED65C4PUA',qty:1},
        {name:'Ceiling speaker',brand:'Origin Acoustics',model:'D65',qty:2},
      ]});
      const amp = await device({manufacturer:'Sonos',model:'Amp Multi',category:'amplification',ru:2});
      const r = (await pm.post(API+'/jobs/'+j.id+'/racks').send({heightU:24,depthIn:24,type:'floor'}).expect(201)).body;
      const url = API+'/racks/'+r.id;
      const doc = {...r.doc,devices:[{id:'amp',modelId:amp.id,name:'Sonos',uBottom:4}]};
      const view = (await pm.put(url).send({expectedVersion:1,doc}).expect(200)).body;
      const units = view.wiring.signals.units;
      const get = (part: string) => units.find((u:any)=>u.part===part);
      expect(get('tx').id).not.toBe(get('rx').id);
      const terminal = {unit:units.find((u:any)=>u.placementId==='amp').id,port:'out7'};
      const speakers = units.filter((u:any)=>u.name.startsWith('Ceiling speaker'));
      expect(speakers).toHaveLength(2);
      const signalEdit = {terminal,connect:{unit:speakers[0].id,port:'speaker'},label:'Kitchen left'};
      const params = {doc,expectedVersion:view.version,signalEdit,expectedWiringRevision:view.wiringRevision};
      await tech.put(url).send(params).expect(403);
      await pm.put(url).send({...params,expectedWiringRevision:undefined}).expect(400);
      await pm.put(url).send({...params,signalEdit:{terminal,connect:{unit:get('rx').id,port:'hdmi-out-1'}}}).expect(409);
      const saved = (await pm.put(url).send(params).expect(200)).body;
      await pm.put(url).send(params).expect(409);
      expect(saved.wiring.signals.links[0]).toMatchObject({from:terminal,to:signalEdit.connect,label:'Kitchen left'});
      const bot = await createUser({ email:'signal@example.com',role:'project_manager' });
      const token = (await admin.post('/api/admin/tokens').send({name:'Signal test',userId:bot.id,scopes:['rackbuilder:read','rackbuilder:write']}).expect(201)).body.token;
      const call = (name:string,body:object)=>request(app).post('/api/agent/tools/'+name).set('Authorization','Bearer '+token).send(body);
      const lookup = await call('rackbuilder_signal_ports',{brand:'Control4',model:'CORE 3'}).expect(200);
      expect(lookup.body.result.profiles[0].ports).toContainEqual(expect.objectContaining({id:'ir-1'}));
      const ampPorts = (await call('rackbuilder_signal_ports',{brand:'Sonos',model:'Amp'}).expect(200)).body.result;
      expect(ampPorts.drawings[0]).toMatchObject({width:448,height:132,drawing:'Rear panel'});
      expect(ampPorts.drawings[0].targets).toEqual(expect.arrayContaining([
        ...['left','right','line-in','arc','sub'].map(id=>expect.objectContaining({kind:'signal',id})),
        ...['network-1','network-2'].map(id=>expect.objectContaining({kind:'network',id})),
        expect.objectContaining({kind:'power',id:'power-in'}),
      ]));
      const change = {terminal:{unit:get('tx').id,port:'cat-out-1'},connect:{unit:get('rx').id,port:'cat-in-1'},label:'TV run'};
      const args = {rackId:r.id,expectedVersion:saved.version,expectedWiringRevision:saved.wiringRevision,change};
      const edited = (await call('rackbuilder_rack_edit_wiring',args).expect(200)).body.result;
      expect(edited.wiring.signals.links).toHaveLength(2);
      expect(edited.runs.flat()).toEqual(expect.arrayContaining([
        expect.objectContaining({cableType:'16/2 Speaker Cable',wireLabel:'Kitchen Left',label:'Kitchen left'}),
        expect.objectContaining({cableType:'Category cable · HDBaseT',label:'TV run'}),
      ]));
      const printed = await tech.get(url+'/print.pdf').buffer(true).parse((res,cb)=>{
        const parts:Buffer[]=[];res.on('data',(c:Buffer)=>parts.push(c));res.on('end',()=>cb(null,Buffer.concat(parts)));
      }).expect(200);
      const text = (await pdfText(printed.body)).body;
      expect(text).toContain('Signal wiring');
      expect(text).toContain('Kitchen Left');
      expect(text).toContain('TV Run');
      expect(text).toContain('16/2 Speaker Cable');
      expect(text).toContain('Category cable');
      await pm.post(url+'/lock').send({expectedVersion:edited.version}).expect(200);
      const locked = (await tech.get(url).expect(200)).body;
      expect(locked.wiring.signals.links).toEqual(edited.wiring.signals.links);
      expect(locked.wiring.signals.speakerWires).toEqual(['16/2']);
      await call('rackbuilder_rack_edit_wiring',{...args,expectedVersion:edited.version,expectedWiringRevision:locked.wiringRevision}).expect(409);
    });
    it('uses the same circuit and field checks in the rack, MCP and technician copy', async () => {
      const j = await job({lines:[
        {name:'Ceiling speaker',brand:'Origin Acoustics',model:'D65',qty:3},
        {name:'HDMI balun kit',brand:'Binary',model:'B-540-EXT-70-SLIM',qty:1},
      ]});
      const amp = await device({manufacturer:'Sonos',model:'Amp Multi',category:'amplification',ru:2});
      const r = (await pm.post(API+'/jobs/'+j.id+'/racks').send({heightU:24,depthIn:24,type:'floor'}).expect(201)).body;
      const url = API+'/racks/'+r.id;
      const doc = {...r.doc,devices:[{id:'amp',modelId:amp.id,name:'Sonos',uBottom:4}]};
      let view = (await pm.put(url).send({expectedVersion:1,doc}).expect(200)).body;
      const adminTool = await createUser({email:'check@example.com',role:'project_manager'});
      const token = (await admin.post('/api/admin/tokens').send({name:'Field check',userId:adminTool.id,
        scopes:['rackbuilder:read','rackbuilder:write']}).expect(201)).body.token;
      const call = (tool:string,body:object)=>request(app).post('/api/agent/tools/'+tool).set('Authorization','Bearer '+token).send(body);
      const units = view.wiring.signals.units;
      const terminal = {unit:units.find((u:any)=>u.placementId==='amp').id,port:'out7'};
      const speakers = units.filter((u:any)=>u.name.startsWith('Ceiling speaker')).map((u:any)=>({unit:u.id,port:'speaker'}));
      expect(speakers).toHaveLength(3);
      const params = (signalEdit:object)=>({doc,expectedVersion:view.version,expectedWiringRevision:view.wiringRevision,signalEdit});
      const send = async (edit:object)=>{view=(await pm.put(url).send(params(edit)).expect(200)).body;};
      await send({terminal,connect:speakers[0],label:'Breakfast nook'});
      const circuit = {mode:'parallel',limit:4,drops:speakers.slice(0,2).map((t:object)=>({terminal:t,value:8}))};
      await pm.put(url).send(params({terminal,circuit:{...circuit,drops:speakers.map((t:object)=>({terminal:t,value:8}))}})).expect(409);
      await send({terminal,circuit});
      await pm.put(url).send(params({terminal:{...terminal,port:'out8'},connect:speakers[1]})).expect(409);
      await pm.put(url).send(params({terminal:speakers[1],connect:null})).expect(409);
      const inspection = {state:'tested',note:'Both speakers checked'};
      await tech.put(url).send(params({terminal,inspection})).expect(403);
      await pm.put(url).send(params({terminal,inspection:{...inspection,by:'spoofed'}})).expect(400);
      const args = {rackId:r.id,expectedVersion:view.version,expectedWiringRevision:view.wiringRevision,change:{terminal,inspection}};
      await call('rackbuilder_rack_edit_wiring',args).expect(200);
      await call('rackbuilder_rack_edit_wiring',args).expect(409);
      view = (await pm.get(url).expect(200)).body;
      const m = (await call('rackbuilder_rack_get',{rackId:r.id,includeWiring:true}).expect(200)).body.result;
      expect(m.wiring.signals.links[0].inspection).toMatchObject({...inspection,by:adminTool.id});
      expect(m.runs).toMatchObject([[{from:terminal,to:speakers[0],stream:false,cableType:'Choose Speaker Cable',wireLabel:'Breakfast Nook',label:'Breakfast nook'}]]);
      expect(m.wiringReview.suggestions).toHaveLength(1);
      expect(m.circuits[0].summary).toContain('4 Ω');
      await send({terminal:speakers[0],connect:terminal,label:'Breakfast left'});
      const renamed = view.wiring.signals.links[0];
      expect(renamed.circuit).toEqual(circuit);
      expect(renamed.inspection.note).toEqual(inspection.note);
      const bytes = await tech.get(url+'/print.pdf').buffer(true).parse((res,cb)=>{
        const parts:Buffer[]=[];res.on('data',(c:Buffer)=>parts.push(c));res.on('end',()=>cb(null,Buffer.concat(parts)));
      }).expect(200);
      const text = (await pdfText(bytes.body)).body;
      for (const line of ['Both speakers checked','4 ohm','Speaker 2','Tested']) expect(text).toContain(line);
      await send({terminal,circuit:{...circuit,drops:circuit.drops.slice(0,1)}});
      expect(view.wiring.signals.links[0].inspection).toBeUndefined();
      await send({terminal,inspection:{state:'landed'}});
      await send({terminal,connect:speakers[2]});
      expect(view.wiring.signals.links[0].inspection).toBeUndefined();
      expect(view.wiring.signals.links[0].circuit).toBeUndefined();
    });
    it('opens product ports, protects writes and reads back the same network link in web and MCP views', async () => {
      const j = await job();
      const parts = [['sw','Araknis','AN-620-SW-R-24-POE'],['rt','Araknis','AN-220-RT'],['wb','WattBox','WB-800-IPVM-12']];
      const devices = [];
      for (const [id,manufacturer,model] of parts) {
        const d = await device({manufacturer,model,category:id==='wb'?'power':'networking'});
        devices.push({id,modelId:d.id,name:model,uBottom:24-devices.length*3});
      }
      const rack = (await pm.post(API+'/jobs/'+j.id+'/racks').send({heightU:24,depthIn:24,type:'floor'}).expect(201)).body;
      const url = API+'/racks/'+rack.id;
      const doc = {...rack.doc,devices};
      const created = (await pm.put(url).send({doc,expectedVersion:1}).expect(200)).body;
      const network = {unit:'placement:wb',port:'network-1'};
      const target = {unit:'placement:sw',port:'socket-12'};
      const body = {doc,expectedVersion:created.version,expectedWiringRevision:created.wiringRevision,networkEdit:{network,target}};
      await tech.put(url).send(body).expect(403);
      await pm.put(url).send({...body,expectedWiringRevision:undefined}).expect(400);
      await pm.put(url).send({...body,networkEdit:{network:{...network,port:'ups-1'},target}}).expect(409);
      const saved = (await pm.put(url).send(body).expect(200)).body;
      await pm.put(url).send(body).expect(409);
      const bot = await createUser({email:'network-rack@example.com',role:'project_manager'});
      const {token} = (await admin.post('/api/admin/tokens').send({name:'Rack',userId:bot.id,scopes:['rackbuilder:read','rackbuilder:write']}).expect(201)).body;
      const call = (name:string,input:object)=>request(app).post('/api/agent/tools/rackbuilder_'+name).set('Authorization','Bearer '+token).send(input);
      const lookup = (await call('signal_ports',{brand:'Araknis',model:'AN-220-RT'}).expect(200)).body.result;
      expect(lookup.network.ports.map((p:any)=>p.role)).toEqual(['lan','wan']);
      const read = (await call('rack_get',{rackId:rack.id,includeWiring:true}).expect(200)).body.result;
      expect(read.illustratedPdf).toMatch(/copy=illustrated/);
      expect(read.wiringRevision).toBe(saved.wiringRevision);
      expect(read.wiring.network.links).toContainEqual({a:network,b:target,manual:true});
      expect(read.networkCables).toContainEqual({a:network,b:target,cableType:'Cat6'});
      expect(read.paths).toContainEqual(expect.objectContaining({deviceId:'sw',number:12,cableType:'Cat6'}));
      const args = {rackId:rack.id,expectedVersion:read.version,expectedWiringRevision:read.wiringRevision,change:{network,target:null}};
      const disconnected = (await call('rack_edit_wiring',args).expect(200)).body.result;
      expect(disconnected.wiring.network.links).not.toContainEqual(expect.objectContaining({a:network}));
      const result = (await tech.get(url).expect(200)).body;
      expect(result.wiring).toEqual(disconnected.wiring);
      expect(result.wiring.panels[0].sockets.some((s:any)=>s.sourceKey===network.unit)).toBe(false);
    });
    it('the bot edits one reviewed port, protecting human autosaves, locks and version history', async () => {
      const j = await job();
      const sw = await device({ manufacturer: 'Araknis', model: 'AN-220-SW-R-24-POE', category: 'networking' });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 24, depthIn: 24, type: 'floor' })).body;
      const url = `${API}/racks/${r.id}`;
      const doc = { ...r.doc, devices: [{ id: 'switch', modelId: sw.id, name: 'Switch', uBottom: 20 }] };
      await pm.put(url).send({ expectedVersion: 1, doc }).expect(200);
      const bot = await createUser({ email: 'rack@example.com', role: 'project_manager' });
      const token = async (scope: string) => (await admin.post('/api/admin/tokens')
        .send({ name: 'Rack ' + scope, userId: bot.id, scopes: [scope] }).expect(201)).body.token;
      const reader = await token('rackbuilder:read'), writer = await token('rackbuilder:write');
      const call = (name: string, body: object, key = writer) => request(app).post('/api/agent/tools/' + name)
        .set('Authorization', 'Bearer ' + key).send(body);
      const read = async () => (await call('rackbuilder_rack_get', { rackId: r.id, includeWiring: true }, reader).expect(200)).body.result;
      const edit = 'rackbuilder_rack_edit_wiring';
      const before = await read();
      const { deviceId } = before.wiring.panels[0];
      expect(deviceId).toBe('switch');
      expect(JSON.stringify(before)).not.toMatch(/msrp|dealerCost|priceCents|costPerUnit/);
      const change = { deviceId, number: 1, label: '  Future TV  ' };
      const args = { rackId: r.id, expectedVersion: before.version, expectedWiringRevision: before.wiringRevision, change };
      await call(edit, args, reader).expect(403);
      await call(edit, { ...args, doc }).expect(400);
      await call(edit, { ...args, change: { ...change, label: 'bad\nname' } }).expect(400);
      await call(edit, { ...args, change: { deviceId, from: 1, to: 2 } }).expect(409);
      await call(edit, { ...args, change: { ...change, number: 27 } }).expect(409);
      const humanDoc = { ...doc, rack: { ...doc.rack, name: 'New room' } };
      const human = (await pm.put(url).send({ expectedVersion: 1, doc: humanDoc }).expect(200)).body;
      expect(human.version).toBe(before.version);
      await call(edit, args).expect(409);
      const current = await read();
      args.expectedWiringRevision = current.wiringRevision;
      const saved = (await call(edit, args).expect(200)).body.result;
      expect(saved.version).toBe(2);
      await call(edit, args).expect(409);
      expect(await read()).toEqual(saved);
      const expected = structuredClone(current.wiring);
      Object.assign(expected.panels[0].sockets[0], { label: 'Future TV', autoLabel: 'Spare' });
      expect(saved.wiring).toEqual(expected);
      expect((await pm.get(url)).body.doc).toEqual(human.doc);
      expect((await pm.get(url + '/versions')).body[0]).toMatchObject({ version: 2, byBot: true });
      const audit = await db.execute(sql`select actor_user_id, actor_kind from core.audit_log where action = 'tool.rackbuilder_rack_edit_wiring'`);
      expect(audit.rows).toEqual([{ actor_user_id: bot.id, actor_kind: 'bot' }]);
      const reset = { ...args, expectedVersion: 2, expectedWiringRevision: saved.wiringRevision, change: { ...change, label: null } };
      expect((await call(edit, reset).expect(200)).body.result.wiring).toEqual(current.wiring);
      await pm.post(url + '/lock').send({ expectedVersion: 3 }).expect(200);
      const locked = await read();
      await call(edit, { ...args, expectedVersion: 3, expectedWiringRevision: locked.wiringRevision }).expect(409);
      expect(await read()).toEqual(locked);
    });
    it('validates port labels, persists across autosaves, and protects locked and older versions', async () => {
      const j = await job();
      const sw = await device({ manufacturer: 'Araknis', model: 'AN-220-SW-R-24-POE', category: 'networking' });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 24, depthIn: 24, type: 'floor' })).body;
      const url = `${API}/racks/${r.id}`;
      const doc = { ...r.doc, devices: [{ id: 'sw', modelId: sw.id, name: 'Switch', uBottom: 20 }] };
      const labelEdit = { deviceId: 'sw', number: 1, label: '  Future TV  ' };
      const body = { expectedVersion: 1, doc, labelEdit };
      expect((await tech.put(url).send(body)).status).toBe(403);
      for (const label of [' ', 'x'.repeat(121), 'a\nb', 10]) {
        expect((await pm.put(url).send({ ...body, labelEdit: { ...labelEdit, label } })).status).toBe(400);
      }
      expect((await pm.put(url).send({ ...body, swap: { deviceId: 'sw', from: 1, to: 3 } })).status).toBe(400);
      expect((await pm.put(url).send({ ...body, labelEdit: { ...labelEdit, number: 27 } })).status).toBe(409);
      expect((await pm.put(url).send(body)).status).toBe(200);
      expect((await pm.put(url).send({ expectedVersion: 1, doc })).status).toBe(200);
      const read = async (suffix = '') => (await tech.get(url + suffix)).body.wiring.panels[0].sockets[0];
      expect(await read()).toMatchObject({ label: 'Future TV', autoLabel: 'Spare' });
      expect((await pm.post(url + '/lock').send({ expectedVersion: 1 })).status).toBe(200);
      const reset = { ...body, labelEdit: { ...labelEdit, label: null } };
      expect((await pm.put(url).send(reset)).status).toBe(409);
      expect((await admin.post(url + '/unlock').send({})).status).toBe(200);
      expect((await pm.put(url).send(reset)).body.version).toBe(2);
      expect((await read()).label).toBe('Spare');
      expect(await read()).not.toHaveProperty('autoLabel');
      expect((await read('?version=1')).label).toBe('Future TV');
      expect((await pm.put(url).send(body)).status).toBe(409);
    });
    it('keeps an under-reserve draft editable and preserves approval after a later settings change', async () => {
      const j = await job();
      const source = await device({ manufacturer: 'Studio', model: 'Rack unit' });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 21, depthIn: 18, type: 'floor' })).body;
      const url = `${API}/racks/${r.id}`;
      const devices = Array.from({ length: 17 }, (_, i) => put(String(i), source.id, 5 + i));
      const save = () => pm.put(url).send({ expectedVersion: 1, doc: { ...r.doc, devices } }).expect(200);
      const saved = (await save()).body;
      expect(saved.checks[0].ok).toBe(true);
      expect(saved.totals.expansion).toEqual({ requiredU: 5, availableU: 4, ok: false });
      await pm.post(url + '/lock').send({ expectedVersion: 1 }).expect(409);
      devices.pop();
      expect((await save()).body.totals.expansion.ok).toBe(true);
      const locked = (await pm.post(url + '/lock').send({ expectedVersion: 1 }).expect(200)).body;
      await admin.put(API + '/settings').send({ ...DEFAULT_SETTINGS, reservePercent: 30 }).expect(200);
      const current = (await tech.get(url)).body;
      expect(current.totals.expansion.ok).toBe(false);
      expect(current.doc).toEqual(locked.doc);
      expect(current.locked).toEqual(locked.locked);
      expect(current.version).toBe(locked.version);
      await admin.post(url + '/unlock').send({}).expect(200);
    });
    it('lock for install records who and when, blocks changes, and only managers unlock', async () => {
      const j = await job();
      const d = await device({ manufacturer: 'Big', model: 'Box', ru: 30 });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 24, depthIn: 24, type: 'floor' })).body;
      // A rack that does not fit cannot be locked.
      await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: { ...r.doc, devices: [{ id: 'x', modelId: d.id, name: 'Box', uBottom: 1 }] } });
      expect((await pm.post(`${API}/racks/${r.id}/lock`).send({ expectedVersion: 1 })).status).toBe(409);
      await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: { ...r.doc, devices: [] } });
      const locked = await pm.post(`${API}/racks/${r.id}/lock`).send({ expectedVersion: 1 });
      expect(locked.status).toBe(200);
      expect(locked.body.locked).toMatchObject({ byName: 'Mike PM', version: 1 });
      const blocked = await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: r.doc });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toMatch(/locked for install/);
      expect((await pm.post(`${API}/racks/${r.id}/unlock`).send({})).status).toBe(403);
      expect((await admin.post(`${API}/racks/${r.id}/unlock`).send({})).body.locked).toBeNull();
      // The next change starts a new version; the locked one stays in the history.
      expect((await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc: r.doc })).body.version).toBe(2);
      const history = (await pm.get(`${API}/racks/${r.id}/versions`)).body;
      expect(history[1].lockedForInstall.byName).toBe('Mike PM');
    });
    it('a locked rack keeps the device facts it was locked with; an unlocked one picks up corrected sizes', async () => {
      const j = await job();
      const triad = await device({ manufacturer: 'Triad', model: 'PAMP', category: 'amplification', ru: 2 });
      const r = (await pm.post(`${API}/jobs/${j.id}/racks`).send({ heightU: 12, depthIn: 20, type: 'wall' })).body;
      const doc = { ...r.doc, devices: [{ id: 'a', modelId: triad.id, name: 'Triad', uBottom: 1 }] };
      await pm.put(`${API}/racks/${r.id}`).send({ expectedVersion: 1, doc });
      await pm.patch(`${API}/devices/${triad.id}`).send({ ru: 1 }); // "listed as 2U but is 1U"
      expect((await pm.get(`${API}/racks/${r.id}`)).body.totals.ruUsed).toBe(1);
      await pm.post(`${API}/racks/${r.id}/lock`).send({ expectedVersion: 1 });
      await pm.patch(`${API}/devices/${triad.id}`).send({ ru: 3 });
      expect((await pm.get(`${API}/racks/${r.id}`)).body.totals.ruUsed).toBe(1);
    });
  });

  describe('from the job, auto-arrange and print (RCK-116, 117, 119)', () => {
    // Seed once before resetDb clears the catalog. The first test in an isolated run
    // must be able to create the same fixture models as a full Rack Builder run.
    beforeAll(async () => { await ensureSeeded(); });
    async function setup() {
      const ups = await device({ manufacturer: 'WattBox', model: 'WB-800-IPVM-12', category: 'power', ru: 2, weightLb: 35, outletCount: 12, msrp: 899 });
      const amp = await device({ manufacturer: 'Episode', model: 'EA-AMP-8D-70A', category: 'amplification', ru: 2, weightLb: 28, watts: 600, msrp: 1499 });
      const sw = await device({ manufacturer: 'Araknis', model: 'AN-310-SW-R-16-POE', category: 'networking', ru: 1, poeBudgetW: 150, msrp: 749 });
      const j = await job({ lines: [
        { name: 'WattBox 800 series', brand: 'WattBox', model: 'WB-800-IPVM-12', qty: 1 },
        { name: 'Episode amp', brand: 'Episode', model: 'EA-AMP-8D-70A', qty: 2 },
        { name: 'Araknis AN-310-SW-R-16-POE', brand: 'Araknis', qty: 1 },
        { name: 'Speaker wire 16/4', qty: 500 },
      ] });
      return { ups, amp, sw, j };
    }
    it('the job lists its rack-mountable lines; job page shows them with the racks', async () => {
      const { j, amp } = await setup();
      const page = (await tech.get(`${API}/jobs/${j.id}`)).body;
      expect(page.job).toMatchObject({ name: 'Theater', number: 'P-2001', customerName: 'Smith Residence', address: '12 Oak Street, Bryn Mawr, PA' });
      expect(page.equipment.lines.map((l: any) => [l.device.model, l.qty])).toEqual([
        ['AN-310-SW-R-16-POE', 1], ['EA-AMP-8D-70A', 2], ['WB-800-IPVM-12', 1]]);
      expect(page.equipment.unmatched).toBe(1);
      expect(JSON.stringify(page)).not.toMatch(/123\.45|costPerUnit|priceCents/);
      expect(page.equipment.lines[1].device.id).toBe(amp.id);
    });
    it('deducts bundled Strong vents and shelves only for the exact specified enclosure', async () => {
      const j = await job({ lines: [{ name:'Strong FS 27U', brand:'Strong', model:'SR-FS-SYSTEM-DC-27U', qty:1 }] });
      const r = (await pm.post(API + '/jobs/' + j.id + '/racks').send({ heightU:27, depthIn:18.25, type:'floor' })).body;
      const docs = [1, 2, 2, 2, 2, 2, 2, 4].map((n, i) => ({
        id: 'accessory-' + i, name: n === 4 ? 'Strong SR-SHELF-FIXED-2U' : 'Strong SR-VENT-' + n + 'U',
        modelId: '7261636b-0000-4000-8000-00000000000' + n, uBottom: 1 + 2 * i,
      }));
      const warnings = async (heightU: number) => (await pm.put(API + '/racks/' + r.id).send({
        expectedVersion: r.version, doc: { ...r.doc, rack: { ...r.doc.rack, heightU }, devices: docs },
      }).expect(200)).body.wiring.warnings.join(' ');
      expect(await warnings(27)).toContain('1 × Strong SR-VENT-1U, 1 × Strong SR-VENT-2U');
      expect(await warnings(27)).not.toContain('SHELF');
      expect(await warnings(24)).toContain('6 × Strong SR-VENT-2U, 1 × Strong SR-SHELF-FIXED-2U');
    });
    it('previews proposal equipment by room and credits included vents without changing the job', async () => {
      await setup();
      await device({ manufacturer: 'Strong', model: 'SR-VENT-1U', category: 'accessories', ru: 1, watts: 0 });
      const preview = async (lines: object[]) => (await pm.post('/api/proposals/os/rack-preview').send({ lines }).expect(200)).body;
      const part = (model: string, location: string, quantity = 1) =>
        ({ model, name: model, sku: model, id: 'line_' + model.replaceAll('-', '') + location, location, quantity });
      const room = (name: string) => [part('SR-FS-SYSTEM-DC-27U', name), part('AN-310-SW-R-16-POE', name),
        part('WB-800-IPVM-12', name), part('EA-AMP-8D-70A', name, 2)];
      const [a, b] = await preview([...room('A'), ...room('B'), part('SR-VENT-1U', 'B'),
        { ...part('EA-AMP-8D-70A','Other', 12), optional: true, selected: false }]);
      expect(a).toMatchObject({ room: 'A', size: 'Quoted 27U floor', included: 5 });
      expect(a.vents).toEqual(b.vents);
      expect(a.parts).toContain((a.vents.two - 5) + ' × 2U vent');
      expect(a.parts).toContain(a.vents.one + ' × 1U vent');
      expect(b.parts).not.toContain(a.vents.one + ' × 1U vent');
      expect(await preview(room('A'))).toEqual([a]);
      const imported = room('A').map(l => ({ ...l, model: 'Series description', name: 'Imported equipment' }));
      expect(await preview(imported)).toEqual([a]);
      const [stock] = await preview([...imported, part('SR-VENT-1U', 'A', a.vents.one + 1)]);
      expect(stock.vents).toEqual({ one: a.vents.one + 2, two: a.vents.two - 1 });
      expect(stock.parts).toContain('1 × 1U vent');
      expect(stock.spare).toEqual(a.spare);
      const [complete] = await preview([...imported, part('SR-VENT-1U', 'A', a.vents.one + 2)]);
      expect(complete.vents).toEqual(stock.vents);
      expect(complete.parts).not.toContain('1 × 1U vent');
    });
    it('previews front covers, guards the reviewed version and keeps the prior layout', async () => {
      const { j, amp } = await setup();
      const bot = await createUser({ email: 'finish@e2e.test', role: 'project_manager', name: 'Layout' });
      const { token } = (await admin.post('/api/admin/tokens').send({ name: 'Layout', userId: bot.id, scopes: ['rackbuilder:read','rackbuilder:write'] })).body;
      const call = (args: object) => request(app).post('/api/agent/tools/rackbuilder_rack_finish').set('Authorization', 'Bearer ' + token).send(args);
      const r = (await pm.post(API + '/jobs/' + j.id + '/racks').send({ heightU: 12, depthIn: 18, type:'floor' })).body;
      const doc = { ...r.doc, devices: [{ id: 'amp', modelId: amp.id, name: 'Amp', uBottom: 3 }] };
      const url = API + '/racks/' + r.id;
      const original = (await pm.put(url).send({ expectedVersion: r.version, doc }).expect(200)).body;
      const input = { rackId:r.id, expectedVersion:original.version, expectedLockRevision:original.lockRevision, moves:[{placementId:'amp',u:5}] };
      const preview = (await call(input).expect(200)).body.result;
      expect(preview.applied).toBe(false);
      expect((await pm.get(url)).body.doc).toEqual(doc);
      const applied = (await call({ ...input, apply:true }).expect(200)).body.result;
      expect(applied.vents).toEqual({ one:0,two:5 });
      expect(applied.devices.find((d:any) => d.placementId === 'amp').u).toBe(5);
      expect(applied.totals.expansion.availableU).toBe(9);
      await call({ ...input, apply:true }).expect(409);
      expect((await pm.get(url + '?version=' + original.version)).body.doc).toEqual(doc);
    });
    it('print: both elevations, wiring, job, lock, schedule and labels with QR; the technician copy has no prices', async () => {
      const { j } = await setup();
      // GrokBot makes the rack from the job; a person locks it.
      const bot = await createUser({ email: 'grok@protechaudiovideo.com', role: 'project_manager', name: 'GrokBot' });
      const { token } = (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['rackbuilder:read', 'rackbuilder:write'] })).body;
      const call = (name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${token}`).send(body);
      const created = await call('rackbuilder_rack_create_from_job', { job: 'P-2001', size: '24-floor', name: 'Main rack' });
      expect(created.status, JSON.stringify(created.body)).toBe(200);
      const rack = created.body.result.rack;
      expect(rack.lockedForInstall).toBeNull();
      const rear = rack.devices.find((d: any) => d.name === 'WattBox WB-800-IPVM-12');
      expect(rear.face).toBe('rear');
      expect(rack.devices.map((d: any) => [d.u, d.name])).toEqual(expect.arrayContaining([
        [24, 'Araknis AN-310-SW-R-16-POE'], [rear.u - 1, 'Strong SR-VENT-2U'],
        [rear.u + 1, 'Strong SR-VENT-2U']]));
      expect(rack.devices.some((d: any) => d.name === 'WattBox WB-800-FP')).toBe(false);
      expect(rack.checks.every((c: any) => c.ok)).toBe(true);
      expect(rack.totals).toMatchObject({ ruUsed: 11, ruFree: 13, poeBudgetW: 150, outlets: 12 });
      // Both the lock revision and UUIDs can contain 899. Check the revision separately.
      expect(rack.lockRevision).toMatch(/^[0-9a-f]{64}$/);
      const response = JSON.stringify(created.body)
        .replace(rack.lockRevision, '<revision>')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>');
      expect(response).not.toMatch(/msrp|899|1499/);
      const versions = (await pm.get(`${API}/racks/${rack.id}/versions`)).body;
      expect(versions[0]).toMatchObject({ savedBy: 'GrokBot', byBot: true });
      expect((await call('rackbuilder_rack_list_for_job', { job: j.id })).body.result.racks.map((r: any) => r.name)).toEqual(['Main rack']);
      expect((await call('rackbuilder_rack_get', { rackId: rack.id })).body.result.totals.watts).toBe(1240);
      const url = `${API}/racks/${rack.id}`;
      const draft = (await pm.get(url)).body;
      const panel = draft.wiring.panels.find((p: any) => p.kind === 'power');
      const labelEdit = { deviceId: panel.deviceId, number: 1, label: 'Switch - Main rack' };
      const edited = await pm.put(url).send({ expectedVersion: 1, doc: draft.doc, labelEdit });
      expect(edited.status).toBe(200);
      expect(edited.body.version).toBe(2);
      expect((await pm.post(url + '/lock').send({ expectedVersion: 2 })).status).toBe(200);

      const techPdf = await tech.get(`${API}/racks/${rack.id}/print.pdf?labels=1`).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      expect(techPdf.status).toBe(200);
      expect(techPdf.headers['content-type']).toBe('application/pdf');
      const tPdf = await pdfText(techPdf.body);
      expect(tPdf.info.total).toBeGreaterThanOrEqual(5);
      expect(tPdf.body).toContain('Power wiring');
      expect(tPdf.body.match(/Switch - Main Rack/g)).toHaveLength(2); // schedule and cable label
      expect(tPdf.body).toContain('rear mounts');
      expect(tPdf.body).toMatch(/Rack elevation/);
      expect(tPdf.body).toMatch(/Main rack/);
      expect(tPdf.body).toMatch(/Theater\s+\|\s+P-2001\s+\|\s+Smith Residence/);
      expect(tPdf.body).toMatch(/Locked for install by Mike PM on/);
      expect(tPdf.body).toMatch(/Equipment schedule/);
      expect(tPdf.body).toMatch(/Labels: Main rack \(Avery 5160/);
      expect(tPdf.body).toMatch(/CABLE\s+Main rack U24/);
      expect(tPdf.body).toMatch(/Technician copy/);
      expect(tPdf.body).not.toMatch(/\$|899|1,499/);
      const officePdf = await admin.get(`${API}/racks/${rack.id}/print.pdf?copy=office`).buffer(true).parse((res, cb) => {
        const chunks: Buffer[] = []; res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
      const oPdf = await pdfText(officePdf.body);
      expect(oPdf.info.total).toBeLessThan(tPdf.info.total);
      expect(oPdf.body).not.toContain('Avery 5160');
      const illustrated = await tech.get(url + '/print.pdf?copy=illustrated').buffer(true).parse((res,cb)=>{
        const chunks: Buffer[] = []; res.on('data',(c:Buffer)=>chunks.push(c)); res.on('end',()=>cb(null,Buffer.concat(chunks)));
      });
      expect(illustrated.status).toBe(200);
      const art = await pdfText(illustrated.body);
      expect(art.body).toContain('Illustrated copy');
      expect(art.body).not.toMatch(/Avery 5160|[$]|1,499/);
      expect(oPdf.body).toMatch(/\$1,499\.00/);
      expect(oPdf.body).toMatch(/Equipment \$4,646\.00/);
    });
    it('bot tools respect role tokens: read needs view, create needs edit', async () => {
      await setup();
      const techBot = await createUser({ email: 'techbot@protechaudiovideo.com', role: 'technician' });
      const { token } = (await admin.post('/api/admin/tokens').send({ name: 'Tech bot', userId: techBot.id, scopes: ['rackbuilder:read', 'rackbuilder:write'] })).body;
      const call = (name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${token}`).send(body);
      expect((await call('rackbuilder_rack_list_for_job', { job: 'P-2001' })).status).toBe(200);
      expect((await call('rackbuilder_list_devices', { q: 'episode' })).body.result.map((d: any) => d.model)).toEqual(['EA-AMP-8D-70A']);
      expect((await call('rackbuilder_rack_create_from_job', { job: 'P-2001', size: '6-wall' })).status).toBe(403);
      expect((await call('rackbuilder_rack_edit_wiring', {})).status).toBe(403);
      expect((await call('rackbuilder_rack_finish', {})).status).toBe(403);
      expect((await call('rackbuilder_media_boxes', {})).status).toBe(200);
      expect((await call('rackbuilder_media_box_save', {})).status).toBe(403);
      expect((await call('rackbuilder_media_box_lock', {})).status).toBe(403);
      const names = visibleTools({ userId: 'x', name: 'x', email: 'x', roleId: 'x', roleName: 'x', isAdmin: false, via: 'session', access: { rackbuilder: 'edit' } })
        .map((t) => t.name).filter((n) => n.startsWith('rackbuilder_'));
      expect(names.sort()).toEqual([
        'rackbuilder_add_favorite', 'rackbuilder_link_project', 'rackbuilder_list_devices',
        'rackbuilder_media_box_assess', 'rackbuilder_media_box_create', 'rackbuilder_media_box_duplicate', 'rackbuilder_media_box_get',
        'rackbuilder_media_box_library', 'rackbuilder_media_box_lock', 'rackbuilder_media_box_restore', 'rackbuilder_media_box_save', 'rackbuilder_media_boxes',
        'rackbuilder_network_plan', 'rackbuilder_project_flow', 'rackbuilder_rack_create_from_job',
        'rackbuilder_rack_edit_wiring', 'rackbuilder_rack_finish', 'rackbuilder_rack_get', 'rackbuilder_rack_history', 'rackbuilder_rack_list_for_job', 'rackbuilder_rack_lock',
        'rackbuilder_search', 'rackbuilder_settings', 'rackbuilder_signal_ports',
      ]);
    });
  });
});


describe('New job rack drafts', () => {
  beforeEach(async () => {
    await resetDb();
    await createUser({ email: 'manager@e2e.test', role: 'project_manager' });
    pm = await loggedIn('manager@e2e.test');
  });
  it('uses the specified wall rack and both short shelves for a conference system even with spare vents', async () => {
    const j = await job();
    const [list] = await db.insert(fieldJobs).values({ name: j.name, coreProjectId: j.id }).returning();
    const entries: [string, string, string?, number?][] = [
      ['Strong', 'Wall Mount Rack System | 18U', 'SR-WMS-18U'],
      ['Araknis', 'Router', 'AN-220-RT'], ['Araknis', 'Switch', 'AN-220-SW-R-16-POE'],
      ['QSC', 'QSC Core Nano'], ['Origin Acoustics', 'Amplifier', 'PROA250.1'],
      ['Elite Core Audio', 'Elite Core Audio 1U Custom Panel'], ['AVPro Edge', 'HDMI Matrix', 'AC-MX-42'],
      ['Barco Commercial', 'Barco Commercial ClickShare C-10'], ['', 'Mini PC'],
      ['Global Caché ', 'Global Caché IP2IR iTach TCP/IP to IR Converter'], ['Xfinity', 'Xfinity X1 TV Box'],
      ['Strong', 'Strong Fixed Rack Shelf - Half Depth | 2U'], ['Strong', 'Shelf', 'SR-SHELF-FIXED-1U-9D'],
      ['Strong', 'Vent', 'SR-VENT-1U', 5], ['Strong', 'Vent', 'SR-VENT-2U', 3],
      ['WattBox', 'Conditioner', 'WB-800-IPVM-12'], ['WattBox', 'Wi-Fi Surge Protector', 'WB-250-IPW-2'],
      ['QSC', 'Table Top Stand for Touchscreen Controller', 'QSC-TSC-710T-G3'],
    ];
    await db.insert(jobItems).values(entries.map(([brand, itemName, modelPartSku, qtyRequired = 1]) => ({
      projectId: list!.id, itemName, brand, modelPartSku, qtyRequired, location: 'Conference Room', itemType: 'Equipment',
    })));
    await queueRackDraft(list!.id, j.id);
    const page = (await pm.get(API + '/jobs/' + j.id)).body;
    const draft = (await pm.get(API + '/racks/' + page.racks[0].id)).body;
    const doc: RackDoc = draft.doc;
    expect(doc.rack).toMatchObject({ heightU: 18, depthIn: 14, type: 'wall' });
    expect(draft.checks.every((c: any) => c.ok)).toBe(true);
    // Keep the specified rack and job lines intact, even though this draft needs more expansion room.
    expect(draft.totals.expansion).toMatchObject({ requiredU: 4, ok: false });
    expect(draft.locked).toBeNull();
    await pm.post(API + '/racks/' + draft.id + '/lock').send({ expectedVersion: draft.version }).expect(409);
    expect(doc.devices.map(d => d.name)).toEqual(expect.arrayContaining([
      'QSC Core Nano', 'Origin Acoustics PROA250.1', 'AVPro Edge AC-MX-42', 'Global Caché IP2IR',
      'Barco ClickShare C-10', 'Xfinity X1 TV Box', 'Generic Mini PC',
    ]));
    expect(doc.devices.filter(p => /Branded panel/.test(p.name))).toMatchObject([{ sourceKey: expect.any(String) }]);
    expect(doc.devices.filter(p => p.face === 'rear').map(p => p.name)).toEqual(['WattBox WB-800-IPVM-12']);
    const shelves = doc.devices.filter(p => /SHELF/.test(p.name));
    expect(shelves).toHaveLength(2);
    for (const shelf of shelves) {
      const load = doc.devices.filter(d => d.shelfId === shelf.id);
      expect(load).toHaveLength(shelf.name.includes('2U') ? 4 : 1);
      expect(load.every(d => d.groupId === shelf.id && d.sourceKey)).toBe(true);
    }
    expect(draft.wiring.warnings.join(' ')).toContain('independent support');
    expect(draft.wiring.warnings.filter((w: string) => w.includes('not placed'))).toEqual(['1 × Vent – Conference Room not placed']);
    const specs = new Map<string, DeviceSpec>(draft.specs.map((s: DeviceSpec) => [s.id, s]));
    expect(autoArrange(doc, specs).devices).toEqual(doc.devices);
  });
  it.each(['offline_acceptance', 'e_signature'] as const)('creates one draft after %s and preserves locked wiring', async method => {
    const j = await job();
    const [list] = await db.insert(fieldJobs).values({ name: j.name, coreProjectId: j.id }).returning();
    for (const [brand, model, name, location] of [
      ['Araknis', 'AN-220-SW-R-24-POE', 'Switch', 'Closet'],
      ['WattBox', 'WB-800-IPVM-12', 'Power conditioner', 'Closet'],
      ['Control4', 'C4-CORE3', 'Controller', 'Closet'],
      ['Control4', 'C4-CORE3', 'Controller', 'Theater'],
      ['Luma', 'CAM', 'Camera', 'West Side'], ['Luma', 'CAM', 'Camera', 'Driveway'], ['Samsung', 'TV', 'Samsung TV', 'Living Room'],
    ]) await db.insert(jobItems).values({ projectId: list!.id, itemName: name, brand, modelPartSku: model, location, qtyRequired: 1, itemType: 'Equipment' });
    const event = {
      coreProjectId: j.id, materialsProjectId: list!.id, customerId: j.customerId, method,
      acceptedAt: new Date().toISOString(), signerName: 'Fixture', paymentSchedule: [], totalCents: 0,
      proposal: { quoteId: 'q', number: 'Q1', version: 1, projectId: 'p', projectNumber: 'P1' },
    };
    await Promise.all([emitProposalAccepted(event), emitProposalAccepted(event)]);
    const page = (await pm.get(API + '/jobs/' + j.id)).body;
    expect(page.racks).toHaveLength(1);
    const url = API + '/racks/' + page.racks[0].id;
    const draft = (await pm.get(url)).body;
    expect(draft.locked).toBeNull();
    expect(draft.doc.devices.filter((p: any) => p.name === 'Control4 CORE 3')).toHaveLength(2);
    const sw = draft.wiring.panels.find((p: any) => p.kind === 'network');
    const load = draft.wiring.panels.find((p: any) => p.kind === 'power');
    expect(load.sockets).toHaveLength(12);
    expect(load.sockets.map((s:any) => s.label).join(',')).not.toMatch(/Camera|Samsung/);
    expect(sw.sockets.map((s: any) => s.label)).toEqual(expect.arrayContaining(['Camera – Driveway', 'Camera – West Side', 'Samsung TV – Living Room']));
    const from = sw.sockets.find((s: any) => s.label === 'Camera – West Side').number;
    const body = { expectedVersion: draft.version, doc: draft.doc, swap: { deviceId: sw.deviceId, from, to: 13 } };
    const saved = await pm.put(url).send(body);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const locked = await pm.post(url + '/lock').send({ expectedVersion: saved.body.version });
    expect(locked.status).toBe(200);
    await db.update(jobItems).set({ location: 'Different room' }).where(eq(jobItems.projectId, list!.id));
    await queueRackDraft(list!.id, j.id);
    const final = (await pm.get(url)).body;
    expect(final.wiring.panels.find((p: any) => p.kind === 'network').sockets[12].label).toBe('Camera – West Side');
    expect(final.locked).toBeTruthy();
    expect((await pm.get(API + '/jobs/' + j.id)).body.racks).toHaveLength(1);
  });
  it('splits distinct rack rooms atomically and never duplicates project devices', async () => {
    const j = await job();
    const [list] = await db.insert(fieldJobs).values({ name: j.name, coreProjectId: j.id }).returning();
    for (const location of ['Closet', 'Office']) {
      for (const model of ['SR-FS-24U', 'AN-220-SW-R-24-POE', 'C4-CORE3'])
        await db.insert(jobItems).values({ projectId: list!.id, itemName: model, modelPartSku: model, location, qtyRequired: 1 });
    }
    await db.insert(jobItems).values({ projectId: list!.id, itemName: 'Camera', location: 'West Side', qtyRequired: 1 });
    await queueRackDraft(list!.id, j.id);
    const page = (await pm.get(API + '/jobs/' + j.id)).body;
    expect(page.racks.map((r: any) => r.name)).toEqual(['Closet rack', 'Office rack']);
    const views = await Promise.all(page.racks.map(async (r: any) => (await pm.get(API + '/racks/' + r.id)).body));
    for (const view of views) {
      expect(view.doc.rack.heightU).toBe(24);
      expect(view.doc.devices.filter((p: any) => p.name === 'Control4 CORE 3')).toHaveLength(1);
      expect(view.equipment.lines.every((l: any) => l.location === view.doc.rack.location)).toBe(true);
    }
    expect(views.flatMap(v => v.wiring.panels[0].sockets).filter(s => s.label === 'Camera – West Side')).toHaveLength(1);
  });

  it('queues new manual acceptances and drops retracted requests before processing', async () => {
    const j = await job();
    const [list] = await db.insert(fieldJobs).values({ name: j.name, coreProjectId: j.id }).returning();
    await db.insert(jobItems).values({ projectId: list!.id, itemName: 'Router', modelPartSku: 'AN-220-RT', qtyRequired: 1 });
    await db.execute(sql`insert into purchasing.job_flags (project_id,core_project_id,accepted_at) values (${list!.id},${j.id},now())`);
    await db.execute(sql`update purchasing.job_flags set accepted_at = null where project_id = ${list!.id}`);
    await retryRackDrafts();
    expect((await pm.get(API + '/jobs/' + j.id)).body.racks).toHaveLength(0);
    await db.execute(sql`update purchasing.job_flags set accepted_at = now() where project_id = ${list!.id}`);
    await retryRackDrafts();
    expect((await pm.get(API + '/jobs/' + j.id)).body.racks).toHaveLength(1);
  });
  it('waits for equipment and never creates a second draft for a manually built rack', async () => {
    const j = await job();
    const [list] = await db.insert(fieldJobs).values({ name: j.name, coreProjectId: j.id }).returning();
    await queueRackDraft(list!.id, j.id);
    expect((await pm.get(API + '/jobs/' + j.id)).body.racks).toHaveLength(0);
    await db.insert(jobItems).values({ projectId: list!.id, itemName: 'Router', modelPartSku: 'AN-220-RT', qtyRequired: 1 });
    await db.execute(sql`update rackbuilder.draft_requests set next_attempt_at = now()`);
    await retryRackDrafts();
    const [another] = await db.insert(fieldJobs).values({ name: 'Another list', coreProjectId: j.id }).returning();
    await queueRackDraft(another!.id, j.id);
    expect((await pm.get(API + '/jobs/' + j.id)).body.racks).toHaveLength(1);
  });
});
