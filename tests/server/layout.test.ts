import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
// Layout (D-49; docs/features/layout.md): the shared drawing logic (rooms, legend counts, scale and cable lengths,
// the document check), the PDF export, and the API: access per role, plans on jobs, saves with the version check,
// and plan PDF uploads through the server and straight to storage. Synthetic PDFs only; nothing leaves the machine.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PDFDocument, degrees } from 'pdf-lib';
import { eq } from 'drizzle-orm';
import { createUser, db, loggedIn, resetDb } from './helpers';
import { setStorage, type FileStorage } from '../../server/platform/files';
import { customers, projects as coreProjects, properties } from '@shared/schema';
import { layoutPlanFiles, layoutPlans } from '@shared/schema/layout';
import { DEVICES } from '@shared/layout/devices';
import { cableCaption, cableFeet, formatFeet, legendLayout, legendRows, parseFeet, roomOf } from '@shared/layout/geometry';
import { parsePlanDoc } from '@shared/layout/doc';
import { EXPORT_PRESETS, exportFileName, exportPlanPdf } from '@shared/layout/export';
import { emptyDoc, type Floor, type PlanDoc } from '@shared/layout/types';
import { MODULES, DEFAULT_ROLES } from '@shared/modules';

const readLogo = () => readFile('client/public/brand/protech-logo-trim.png');
const API = '/api/layout';
const FILE_ID = '00000000-0000-4000-8000-000000000001';

const floor = (id: string, o: Partial<Floor> = {}): Floor => ({
  id, name: id, fileId: FILE_ID, pageIndex: 0, widthPt: 2592, heightPt: 1728, rotation: 0, legend: { x: 2000, y: 40, scale: 1, visible: true }, ...o,
});
const docWith = (o: Partial<PlanDoc>): PlanDoc => ({ ...emptyDoc({ address: '12 Oak Street', designer: 'Ben' }), ...o });

/** A synthetic plan set: a 36"×24" sheet and a page stored rotated 90°, as scanned plans often are. */
async function planPdf(pages: { w: number; h: number; rotate?: number }[] = [{ w: 2592, h: 1728 }]) {
  const pdf = await PDFDocument.create();
  for (const p of pages) {
    const page = pdf.addPage([p.w, p.h]);
    page.drawRectangle({ x: 100, y: 100, width: p.w - 200, height: p.h - 200, borderWidth: 4 });
    if (p.rotate) page.setRotation(degrees(p.rotate));
  }
  return Buffer.from(await pdf.save());
}

// ---------------------------------------------------------------------------------------------------------
// Shared logic
// ---------------------------------------------------------------------------------------------------------
describe('Layout drawing logic', () => {
  it('reads typed lengths in feet and writes them back (LAY-06)', () => {
    expect(parseFeet('12')).toBe(12);
    expect(parseFeet('12.5')).toBe(12.5);
    expect(parseFeet(`12'6"`)).toBe(12.5);
    expect(parseFeet('12 ft 6 in')).toBe(12.5);
    expect(parseFeet('12’ 6”')).toBe(12.5);
    expect(parseFeet('12-6')).toBe(12.5);
    expect(parseFeet('abc')).toBeNull();
    expect(parseFeet('0')).toBeNull();
    expect(formatFeet(42)).toBe(`42'`);
    expect(formatFeet(12.5)).toBe(`12'6"`);
    expect(formatFeet(9.999)).toBe(`10'`);
  });

  it('cable runs show their length once the floor has a scale (LAY-33, LAY-06)', () => {
    const points: [number, number][] = [[0, 0], [300, 0], [300, 400]];
    expect(cableFeet(points, {})).toBeNull();
    expect(cableFeet(points, { ptsPerFt: 10 })).toBe(70);
    expect(cableCaption({ label: 'Cat6 to rack', points }, { ptsPerFt: 10 })).toBe(`Cat6 to rack · 70'`);
    expect(cableCaption({ points }, undefined)).toBe('');
  });

  it('a device belongs to the smallest room around it, on its own floor (LAY-32)', () => {
    const suite = { id: 'suite', floorId: 'f1', name: 'Primary suite', points: [[0, 0], [1000, 0], [1000, 1000], [0, 1000]] as [number, number][] };
    const closet = { id: 'closet', floorId: 'f1', name: 'Closet', points: [[100, 100], [300, 100], [300, 300], [100, 300]] as [number, number][] };
    expect(roomOf({ x: 200, y: 200, floorId: 'f1' }, [suite, closet])?.id).toBe('closet');
    expect(roomOf({ x: 600, y: 600, floorId: 'f1' }, [suite, closet])?.id).toBe('suite');
    expect(roomOf({ x: 200, y: 200, floorId: 'f2' }, [suite, closet])).toBeNull();
    expect(roomOf({ x: 2000, y: 200, floorId: 'f1' }, [suite, closet])).toBeNull();
  });

  it('the legend counts only the icons placed on that floor, in template order (LAY-34)', () => {
    const doc = docWith({
      floors: [floor('f1'), floor('f2')],
      devices: [
        { id: 'a', floorId: 'f1', type: 'tv', x: 1, y: 1, rot: 0, size: 1 },
        { id: 'b', floorId: 'f1', type: 'ceiling_speaker', x: 1, y: 1, rot: 0, size: 1 },
        { id: 'c', floorId: 'f1', type: 'ceiling_speaker', x: 1, y: 1, rot: 0, size: 1 },
        { id: 'd', floorId: 'f2', type: 'ap', x: 1, y: 1, rot: 0, size: 1 },
      ],
    });
    expect(legendRows(doc, 'f1').map((r) => [r.def.type, r.count])).toEqual([['tv', 1], ['ceiling_speaker', 2]]);
    const texts = legendLayout(doc, 'Design plan', doc.floors[0]!).prims.filter((p) => p.k === 'text').map((p) => (p as { text: string }).text);
    expect(texts).toEqual(expect.arrayContaining(['12 OAK STREET', 'CREATED BY: BEN', '(1) TV - DATA/AV JACK', '(2) IN-CEILING SPEAKER']));
  });

  it('keeps one branded header when empty and adds one Illustrator row per device type', () => {
    const f = floor('main');
    const doc = emptyDoc({ designer: 'Ben' });
    const empty = legendLayout(doc, 'Design plan', f);
    expect(empty.icons).toHaveLength(0);
    expect(empty.prims.filter(p => p.k === 'text').map(p => p.text)).toEqual(['DESIGN PLAN', 'CREATED BY: BEN']);
    expect(empty.logo.w / empty.logo.h).toBeCloseTo(863 / 306);
    expect(empty.logo.y + empty.logo.h).toBeLessThan(empty.box.y + empty.box.h);
    doc.devices = DEVICES.map(({ type }) => ({ id: type, type, floorId: f.id, x: 0, y: 0, size: 1, rot: 0 }));
    const key = legendLayout(doc, 'Design plan', f);
    expect(key.icons.slice(0, 9).map(i => i.def.type)).toEqual([
      'ap', 'tv', 'ceiling_speaker', 'wall_speaker', 'wall_sub', 'touchscreen', 'doorbell', 'camera', 'data_jack',
    ]);
    for (const [type, name] of [
      ['wireless_sub', 'WIRELESS SUBWOOFER'],
      ['wireless_soundbar', 'WIRELESS SOUNDBAR'],
      ['smoke_co', 'STANDARD SMOKE/CO DETECTOR'],
      ['smoke_co_monitored', 'ALARM-MONITORED SMOKE/CO DETECTOR'],
    ]) {
      expect(key.prims).toContainEqual(expect.objectContaining({
        text: '(1) ' + name, legendRow: expect.objectContaining({ type }),
      }));
    }
    expect(key.box.h).toBeCloseTo((DEVICES.length + 1) * key.box.w * 35 / 260);
    for (const label of key.prims) {
      if (label.k !== 'text' || label.anchor !== 'start') continue;
      expect(label.mono).toBe(true);
      expect(label.x + label.size * 0.6 * label.text.length).toBeLessThan(key.box.x + key.box.w);
    }
  });

  it('the icon set has the ProTech devices, each with a name and a known shape (LAY-10)', () => {
    expect(DEVICES.length).toBeGreaterThanOrEqual(30);
    expect(new Set(DEVICES.map((d) => d.type)).size).toBe(DEVICES.length);
    for (const t of ['ceiling_speaker', 'wall_speaker', 'wall_sub', 'tv', 'soundbar', 'ap', 'touchscreen', 'doorbell', 'camera', 'rack', 'shade']) {
      expect(DEVICES.some((d) => d.type === t)).toBe(true);
    }
  });

  it('the document check refuses unknown icons, items on missing floors and bad numbers', () => {
    const ok = docWith({ floors: [floor('f1')], devices: [{ id: 'a', floorId: 'f1', type: 'tv', x: 1, y: 1, rot: 0, size: 1 }] });
    expect(parsePlanDoc(ok).devices).toHaveLength(1);
    expect(() => parsePlanDoc({ ...ok, devices: [{ ...ok.devices[0]!, type: 'toaster' }] })).toThrow(/unknown device type/);
    expect(() => parsePlanDoc({ ...ok, devices: [{ ...ok.devices[0]!, floorId: 'nope' }] })).toThrow(/not in the plan/);
    expect(() => parsePlanDoc({ ...ok, iconScale: Number.NaN })).toThrow();
    expect(() => parsePlanDoc({ ...ok, floors: [floor('f1'), floor('f1')] })).toThrow(/share the id/);
  });
});

describe('Layout PDF export (LAY-40, LAY-41, LAY-04)', () => {
  it('keeps each page at its own size, rotated pages upright, and only the chosen floors', async () => {
    const bytes = await planPdf([{ w: 2592, h: 1728 }, { w: 1728, h: 2592, rotate: 90 }]);
    const doc = docWith({
      floors: [floor('f1'), floor('f2', { pageIndex: 1, widthPt: 2592, heightPt: 1728, rotation: 90 }), floor('f3', { pageIndex: 0 })],
      devices: [{ id: 'a', floorId: 'f1', type: 'tv', x: 400, y: 300, rot: 0, size: 1, label: 'TV-1' }, { id: 'b', floorId: 'f2', type: 'ap', x: 10, y: 10, rot: 45, size: 2 }],
      rooms: [{ id: 'r', floorId: 'f1', name: 'Living room', points: [[0, 0], [500, 0], [500, 500]] }],
      cables: [{ id: 'c', floorId: 'f1', points: [[0, 0], [100, 0]], color: '#0ea5e9', label: 'Cat6 ✓' }],
    });
    const reads: string[] = [];
    let logos = 0;
    const out = await exportPlanPdf(doc, 'Design plan', { floorIds: ['f1', 'f2'], ...EXPORT_PRESETS.tech }, async (id) => { reads.push(id); return bytes; }, () => { logos++; return readLogo(); });
    expect(logos).toBe(1);
    const pdf = await PDFDocument.load(out);
    expect(pdf.getPageCount()).toBe(2);
    expect(pdf.getPages().map((p) => [p.getWidth(), p.getHeight()])).toEqual([[2592, 1728], [2592, 1728]]);
    expect(pdf.getTitle()).toBe('12 Oak Street - Design Plan');
    expect(reads).toEqual([FILE_ID]); // the source PDF is read once
    const client = await exportPlanPdf(doc, 'Design plan', { floorIds: ['f1'], ...EXPORT_PRESETS.client }, async () => bytes, readLogo);
    expect((await PDFDocument.load(client)).getPageCount()).toBe(1);
    expect(exportFileName(doc, 'Design plan', 'client')).toBe('12 Oak Street - Design Plan.pdf');
    expect(exportFileName({ address: '' }, 'Main/house', 'tech')).toBe('Main house - Tech Plan.pdf');
  });
});

// ---------------------------------------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------------------------------------
const memory = new Map<string, Buffer>();
const memoryStorage: FileStorage = {
  kind: 'local',
  async put(key, data) { memory.set(key, data); },
  async get(key) { return memory.get(key) ?? null; },
  async delete(key) { memory.delete(key); },
};
/** Blob as the browser would see it: big files are sent straight to storage with a one-file token. */
const blobLike: FileStorage = {
  ...memoryStorage,
  kind: 'blob',
  async size(key) { return memory.get(key)?.length ?? null; },
  async grantUpload(key, opts) { return `token:${key}:${opts.maxBytes}`; },
};

type Agent = Awaited<ReturnType<typeof loggedIn>>;
let admin: Agent, pm: Agent, tech: Agent, va: Agent;

async function job(name = 'Theater') {
  const [c] = await db.insert(customers).values({ displayName: 'Smith Residence', source: 'dtools' }).returning();
  const [p] = await db.insert(properties).values({ customerId: c!.id, address1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA' }).returning();
  const [j] = await db.insert(coreProjects).values({ customerId: c!.id, propertyId: p!.id, name, number: 'P-2001', status: 'active', dtoolsId: `dt-${Math.random()}` }).returning();
  return j!;
}

async function newPlan(as: Agent, jobId: string, name?: string) {
  const res = await as.post(`${API}/jobs/${jobId}/plans`).send(name ? { name } : {});
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; name: string; version: number; doc: PlanDoc; job: { id: string; address: string } };
}

async function uploadSmall(as: Agent, planId: string, bytes: Buffer, pageCount = 1) {
  const plan = await as.post(`${API}/plans/${planId}/files`).send({ name: 'First_Floor.pdf', size: bytes.length, contentType: 'application/pdf', pageCount });
  expect(plan.status, JSON.stringify(plan.body)).toBe(201);
  expect(plan.body.mode).toBe('server');
  const sent = await as.put(plan.body.url).set('Content-Type', 'application/octet-stream').send(bytes);
  expect(sent.status, JSON.stringify(sent.body)).toBe(200);
  return sent.body as { id: string; status: string; pageCount: number };
}

describe('Layout API', () => {
  beforeAll(() => setStorage(memoryStorage));
  afterAll(() => setStorage(undefined));
  beforeEach(async () => {
    memory.clear();
    setStorage(memoryStorage);
    await resetDb();
    await createUser({ email: 'admin@protechaudiovideo.com', role: 'admin', name: 'Ben Admin' });
    await createUser({ email: 'pm@protechaudiovideo.com', role: 'project_manager', name: 'Mike PM' });
    await createUser({ email: 'tech@protechaudiovideo.com', role: 'technician', name: 'Tom Tech' });
    await createUser({ email: 'va@protechaudiovideo.com', role: 'virtual_assistant' });
    [admin, pm, tech, va] = await Promise.all(['admin', 'pm', 'tech', 'va'].map((u) => loggedIn(`${u}@protechaudiovideo.com`)));
  });

  it('is a Design tools module: PM edit, Technician view, Virtual Assistant none (D-49)', () => {
    expect(MODULES.find((m) => m.key === 'layout')).toMatchObject({ name: 'Floor Plan Design', group: 'Design tools' });
    const level = (role: string) => (DEFAULT_ROLES.find((r) => r.key === role)!.permissions as Record<string, string>).layout;
    expect([level('project_manager'), level('technician'), level('virtual_assistant')]).toEqual(['edit', 'view', 'none']);
  });

  it('checks access on every route: view reads, edit changes, manage deletes, none gets nothing', async () => {
    const j = await job();
    expect((await va.get(`${API}/home`)).status).toBe(403);
    expect((await va.get(`${API}/jobs`)).status).toBe(403);
    expect((await tech.post(`${API}/jobs/${j.id}/plans`).send({})).status).toBe(403);
    const plan = await newPlan(pm, j.id);
    expect((await tech.get(`${API}/plans/${plan.id}`)).status).toBe(200);
    expect((await va.get(`${API}/plans/${plan.id}`)).status).toBe(403);
    expect((await tech.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 1, doc: plan.doc })).status).toBe(403);
    expect((await tech.patch(`${API}/plans/${plan.id}`).send({ name: 'Mine' })).status).toBe(403);
    expect((await tech.post(`${API}/plans/${plan.id}/files`).send({ name: 'a.pdf', size: 10, contentType: 'application/pdf', pageCount: 1 })).status).toBe(403);
    expect((await pm.delete(`${API}/plans/${plan.id}`)).status).toBe(403);
    expect((await admin.delete(`${API}/plans/${plan.id}`)).status).toBe(204);
    expect((await pm.get(`${API}/plans/${plan.id}`)).status).toBe(404);
    expect((await pm.get(`${API}/plans/not-a-uuid`)).status).toBe(404);
  });

  it('a plan belongs to a job; its title block starts with the job address and the designer (LAY-01, LAY-50)', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id);
    expect(plan).toMatchObject({ name: 'Design plan', version: 1, job: { id: j.id, name: 'Theater', customerName: 'Smith Residence' } });
    expect(plan.doc).toMatchObject({ schema: 1, address: '12 Oak Street, Bryn Mawr, PA', designer: 'Mike PM', floors: [] });
    expect((await newPlan(pm, j.id)).name).toBe('Design plan 2');
    expect((await newPlan(pm, j.id, 'Basement AV')).name).toBe('Basement AV');
    const home = await tech.get(`${API}/home`);
    expect(home.body.jobs).toHaveLength(1);
    expect(home.body.jobs[0].plans.map((p: { name: string }) => p.name).sort()).toEqual(['Basement AV', 'Design plan', 'Design plan 2']);
    expect((await tech.get(`${API}/home?q=smith`)).body.jobs).toHaveLength(1);
    expect((await tech.get(`${API}/home?q=nothing-like-this`)).body.jobs).toHaveLength(0);
    const forJob = await tech.get(`${API}/jobs/${j.id}`);
    expect(forJob.body.job.name).toBe('Theater');
    expect(forJob.body.plans).toHaveLength(3);
    expect((await pm.post(`${API}/jobs/00000000-0000-4000-8000-0000000000aa/plans`).send({})).status).toBe(404);
    const renamed = await pm.patch(`${API}/plans/${plan.id}`).send({ name: 'Whole house' });
    expect(renamed.body.name).toBe('Whole house');
    expect((await pm.patch(`${API}/plans/${plan.id}`).send({ name: '  ' })).status).toBe(400);
  });

  it('duplicates a saved drawing with independent floor PDFs, label edits and cleanup', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id, 'House');
    const original = `${API}/plans/${plan.id}`;
    const file = await uploadSmall(pm, plan.id, await planPdf([{ w: 2592, h: 1728 }, { w: 2592, h: 1728 }]), 2);
    await uploadSmall(pm, plan.id, await planPdf()); // an unused file retained for undo
    const doc = docWith({
      floors: [floor('f1', { fileId: file.id }), floor('f2', { fileId: file.id, pageIndex: 1 })],
      devices: [{ id: 'a', floorId: 'f2', type: 'tv', label: 'TV - Gym', wireLabel: 'GYM-TV', x: 10, y: 10, rot: 0, size: 1 }],
    });
    await pm.put(original).send({ expectedVersion: 1, doc }).expect(200);
    await tech.post(original + '/duplicate').send({}).expect(403);
    await pm.post(original + '/duplicate').send({ coreProjectId: j.id }).expect(400);
    const { body: copy } = await pm.post(original + '/duplicate').send({}).expect(201);
    expect(copy).toMatchObject({ name: 'House (Copy)', job: { id: j.id }, version: 1 });
    expect(copy.id).not.toBe(plan.id);
    expect(copy.files).toHaveLength(1);
    const fileId = copy.files[0].id;
    expect(fileId).not.toBe(file.id);
    expect(copy.doc).toEqual({ ...doc, floors: doc.floors.map(f => ({ ...f, fileId })) });
    const duplicate = `${API}/plans/${copy.id}`;
    await pm.put(duplicate).send({ expectedVersion: 1, doc }).expect(400);
    copy.doc.devices[0].wireLabel = 'HT-TV';
    await pm.put(duplicate).send({ expectedVersion: 1, doc: copy.doc }).expect(200);
    expect((await tech.get(original)).body.doc).toEqual(doc);

    await pm.put(original).send({ expectedVersion: 2, doc: emptyDoc() }).expect(200);
    await pm.delete(original + '/files/' + file.id).expect(204);
    await tech.get(duplicate + '/files/' + fileId + '/content').expect(200);
    expect((await pm.post(original + '/duplicate').send({}).expect(201)).body).toMatchObject({ name: 'House (Copy 2)', files: [] });
    await admin.delete(original).expect(204);
    await pm.post(original + '/duplicate').send({}).expect(404);
    await tech.get(duplicate + '/files/' + fileId + '/content').expect(200);
    await pm.put(duplicate).send({ expectedVersion: 2, doc: emptyDoc() }).expect(200);
    await pm.delete(duplicate + '/files/' + fileId).expect(204);
    // The opening revision still references the private PDF after removing both live sheets.
    expect(memory.size).toBe(2);
    const recovered = (await pm.post(duplicate + '/save-as').send({ expectedVersion: 3, recoverVersion: 2,
      requestId: randomUUID(), name: 'Recovered', folder: 'History' }).expect(201)).body;
    expect(recovered.doc.devices[0].wireLabel).toBe('HT-TV');
    expect(recovered.doc.floors).toHaveLength(2);
    await tech.get(`${API}/plans/${recovered.id}/files/${recovered.files[0].id}/content`).expect(200);
  });

  it('copies pending edits, retries once, preserves the source and offers opening-session recovery', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id, 'House');
    const url = `${API}/plans/${plan.id}`;
    const doc = { ...plan.doc, address: 'Pending change' };
    const input = { expectedVersion: 1, doc, requestId: randomUUID(), name: 'Proposed', folder: 'Review' };
    for (const route of ['/save-as', '/folder', '/make-current']) await tech.post(url + route).send(input).expect(403);
    const copies = await Promise.all([admin, admin].map(a => a.post(url + '/save-as').send(input)));
    expect(copies.map(r => r.status).sort()).toEqual([200, 201]);
    const draft = copies[0]!.body;
    expect(copies[1]!.body.id).toBe(draft.id);
    expect(draft).toMatchObject({ status: 'draft', folder: 'Review', doc });
    expect((await tech.get(url)).body.doc).toEqual(plan.doc);
    await admin.post(url + '/save-as').send({ ...input, name: 'Different' }).expect(409);
    for (const version of [1, 2]) {
      await pm.put(url).send({ expectedVersion: version, openingVersion: 1, doc }).expect(200);
    }
    expect((await tech.get(url + '/revisions')).body.items.map((i: { version: number }) => i.version)).toEqual([1]);
    await pm.post(url + '/save-as').send({ ...input, requestId: randomUUID() }).expect(409);
    const issued = { expectedVersion: 3, preview: true };
    const preview = (await pm.post(url + '/make-current').send(issued).expect(200)).body;
    await pm.post(url + '/make-current').send({ ...issued, preview: false, token: preview.token }).expect(200);
    await pm.put(url).send({ expectedVersion: 4, doc }).expect(409);
    await pm.patch(url).send({ name: 'Rename' }).expect(409);
    await pm.post(url + '/files').send({ name: 'x.pdf', size: 10, contentType: 'application/pdf', pageCount: 1 }).expect(409);
    const restored = (await pm.post(url + '/save-as').send({ expectedVersion: 4, name: 'Recovered', folder: '',
      requestId: randomUUID(), recoverVersion: 1 }).expect(201)).body;
    expect(restored.doc).toEqual(plan.doc);
    expect((await tech.get(url)).body).toMatchObject({ status: 'current', issued: true, doc });
  });

  it('uploads a small plan PDF through the server; floors may only use this plan’s ready PDFs (LAY-02)', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id);
    const bytes = await planPdf([{ w: 2592, h: 1728 }, { w: 2592, h: 1728 }]);
    const file = await uploadSmall(pm, plan.id, bytes, 2);
    expect(file).toMatchObject({ status: 'ready', pageCount: 2 });
    const got = await tech.get(`${API}/plans/${plan.id}/files/${file.id}/content`).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(got.status).toBe(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    expect(Buffer.compare(got.body as Buffer, bytes)).toBe(0);
    expect((await va.get(`${API}/plans/${plan.id}/files/${file.id}/content`)).status).toBe(403);

    const doc = docWith({ floors: [floor('f1', { fileId: file.id }), floor('f2', { fileId: file.id, pageIndex: 1 })] });
    const saved = await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 1, doc });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const opened = await tech.get(`${API}/plans/${plan.id}`);
    expect(opened.body.files).toEqual([expect.objectContaining({ id: file.id, name: 'First_Floor.pdf', pageCount: 2 })]);
    expect(opened.body.doc.floors).toHaveLength(2);

    // A floor pointing at another plan's PDF is refused.
    const other = await newPlan(pm, j.id);
    const bad = await pm.put(`${API}/plans/${other.id}`).send({ expectedVersion: 1, doc });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('unknown_file');
    // In use: the PDF cannot be removed while a floor shows it.
    expect((await pm.delete(`${API}/plans/${plan.id}/files/${file.id}`)).status).toBe(400);
  });

  it('refuses files that are not PDFs, empty, too big or not the announced size (LAY-02)', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id);
    expect((await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'photo.jpg', size: 10, contentType: 'image/jpeg', pageCount: 1 })).body.code).toBe('not_pdf');
    expect((await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'a.pdf', size: 0, contentType: 'application/pdf', pageCount: 1 })).body.code).toBe('empty');
    expect((await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'a.pdf', size: 300 * 1024 * 1024, contentType: 'application/pdf', pageCount: 1 })).status).toBe(413);
    const fake = Buffer.from('not a pdf at all, just text');
    const up = await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'a.pdf', size: fake.length, contentType: 'application/pdf', pageCount: 1 });
    const sent = await pm.put(up.body.url).set('Content-Type', 'application/octet-stream').send(fake);
    expect(sent.status).toBe(400);
    expect(sent.body.code).toBe('not_pdf');
    const real = await planPdf();
    const up2 = await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'b.pdf', size: real.length + 5, contentType: 'application/pdf', pageCount: 1 });
    expect((await pm.put(up2.body.url).set('Content-Type', 'application/octet-stream').send(real)).status).toBe(400);
    // Someone else cannot finish my upload.
    const up3 = await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'c.pdf', size: real.length, contentType: 'application/pdf', pageCount: 1 });
    expect((await admin.put(up3.body.url).set('Content-Type', 'application/octet-stream').send(real)).status).toBe(404);
    // Giving up deletes the row.
    expect((await pm.delete(`${API}/plans/${plan.id}/files/${up3.body.id}`)).status).toBe(204);
    expect(await db.select().from(layoutPlanFiles).where(eq(layoutPlanFiles.id, up3.body.id))).toHaveLength(0);
  });

  it('sends big plan PDFs straight to storage with a one-file token, then checks they arrived (LAY-03)', async () => {
    setStorage(blobLike);
    const j = await job();
    const plan = await newPlan(pm, j.id);
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(5 * 1024 * 1024, 32)]);
    const up = await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 'Scan.pdf', size: big.length, contentType: 'application/pdf', pageCount: 3 });
    expect(up.status).toBe(201);
    expect(up.body).toMatchObject({ mode: 'direct', clientToken: `token:${up.body.pathname}:${big.length}`, completeUrl: `/api/layout/plans/${plan.id}/files/${up.body.id}/complete` });
    expect(up.body.pathname).toMatch(new RegExp(`^layout/${plan.id}/`));
    // Not arrived yet.
    expect((await pm.post(up.body.completeUrl)).body.code).toBe('not_received');
    memory.set(up.body.pathname, big); // the browser's direct upload
    const done = await pm.post(up.body.completeUrl);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ status: 'ready', size: big.length, pageCount: 3 });
    // A small file never takes the direct path.
    const small = await pm.post(`${API}/plans/${plan.id}/files`).send({ name: 's.pdf', size: 1000, contentType: 'application/pdf', pageCount: 1 });
    expect(small.body.mode).toBe('server');
  });

  it('saves with the version it started from; a stale save gets 409 with who saved (LAY-43)', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id);
    const file = await uploadSmall(pm, plan.id, await planPdf());
    const doc = docWith({ floors: [floor('f1', { fileId: file.id })], devices: [{ id: 'a', floorId: 'f1', type: 'tv', x: 10, y: 10, rot: 0, size: 1 }] });
    const first = await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 1, doc });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ version: 2, updatedByName: 'Mike PM' });
    // Admin saves from version 2; the PM's next autosave still says 2.
    const second = await admin.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 2, doc: { ...doc, devices: [] } });
    expect(second.body.version).toBe(3);
    const stale = await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 2, doc });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'stale', current: { version: 3, updatedByName: 'Ben Admin' } });
    expect(stale.body.error).toMatch(/Ben Admin saved this plan since you opened it/);
    const [row] = await db.select().from(layoutPlans).where(eq(layoutPlans.id, plan.id));
    expect(row).toMatchObject({ version: 3, deviceCount: 0, floorCount: 1 });
    // "Keep mine": save again on top of the current version.
    const kept = await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 3, doc });
    expect(kept.body.version).toBe(4);
    expect((await tech.get(`${API}/plans/${plan.id}`)).body.doc.devices).toHaveLength(1);
    // A broken document is refused with the reason.
    const broken = await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 4, doc: { ...doc, devices: [{ ...doc.devices[0], type: 'toaster' }] } });
    expect(broken.status).toBe(400);
    expect(broken.body.error).toMatch(/unknown device type/);
  });

  it('opening a plan clears PDFs no floor has used for a day; recent ones stay for undo', async () => {
    const j = await job();
    const plan = await newPlan(pm, j.id);
    const used = await uploadSmall(pm, plan.id, await planPdf());
    const recent = await uploadSmall(pm, plan.id, await planPdf());
    const old = await uploadSmall(pm, plan.id, await planPdf());
    await pm.put(`${API}/plans/${plan.id}`).send({ expectedVersion: 1, doc: docWith({ floors: [floor('f1', { fileId: used.id })] }) });
    await db.update(layoutPlanFiles).set({ createdAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(layoutPlanFiles.id, old.id));
    await db.update(layoutPlanFiles).set({ createdAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(layoutPlanFiles.id, used.id));
    const before = memory.size;
    await tech.get(`${API}/plans/${plan.id}`);
    const left = (await db.select().from(layoutPlanFiles).where(eq(layoutPlanFiles.planId, plan.id))).map((f) => f.id).sort();
    expect(left).toEqual([used.id, recent.id].sort());
    expect(memory.size).toBe(before - 1);
  });
});
