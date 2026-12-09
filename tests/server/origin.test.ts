// Origin Calculator module API: catalog, calculator, saved projects, sharing, Database page,
// analytics, datasheets, the start-up seed, the spreadsheet import and role access.
import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { originAmplifierSpecs, originSavedConfigs, originSpeakerSpecs } from '@shared/schema';
import { ensureOriginCatalog, findDatasheetForSpeaker, datasheetEntries } from '../../server/origin/catalog';
import { importOriginXlsx, parseAmpChannels, parseHiZTaps, parseImpedanceOhms, parseWatts } from '../../server/origin/xlsx-import';
import { saveFile } from '../../server/platform/files';
import { agent, app, createUser, db, loggedIn, ORIGIN, resetDb } from './helpers';

const golden = JSON.parse(readFileSync(new URL('./fixtures/origin/golden.json', import.meta.url), 'utf8'));

beforeEach(async () => {
  await resetDb();
  await ensureOriginCatalog(db);
});

const as = async (role: 'admin' | 'project_manager' | 'technician' | 'virtual_assistant', email = `${role}@example.com`, name?: string) => {
  await createUser({ email, role, name });
  return loggedIn(email);
};
const speakerId = async (name: string) => String((await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.name, name)))[0]!.id);
const zone = (name: string, groups: unknown[]) => ({ name, speakerGroups: groups });

describe('access by ProTech OS role (D-14, ORG-075)', () => {
  it('needs a login', async () => {
    expect((await agent().get('/api/origin/speakers')).status).toBe(401);
    expect((await agent().post('/api/origin/calculate/project').send({ zones: [] })).status).toBe(401);
  });

  it('Virtual Assistant (none) cannot open Origin', async () => {
    const va = await as('virtual_assistant');
    for (const url of ['/api/origin/speakers', '/api/origin/configs', '/api/origin/specs/speakers']) expect((await va.get(url)).status).toBe(403);
    expect((await va.post('/api/origin/calculate/project').send({})).status).toBe(403);
  });

  it('Technician (view) uses the calculator and opens own projects but cannot save, share or edit the catalog', async () => {
    const tech = await as('technician');
    expect((await tech.get('/api/origin/speakers')).status).toBe(200);
    expect((await tech.get('/api/origin/configs')).status).toBe(200);
    const calc = await tech.post('/api/origin/calculate/project').send({ zones: [zone('Z', [{ speakerId: await speakerId('D65'), quantity: 2, impedanceMode: 'lowZ' }])] });
    expect(calc.status).toBe(200);
    expect((await tech.post('/api/origin/configs').send({ name: 'x', config: { zones: [] } })).status).toBe(403);
    expect((await tech.post('/api/origin/configs/1/share')).status).toBe(403);
    expect((await tech.post('/api/origin/specs/speakers').send({ name: 'X' })).status).toBe(403);
    expect((await tech.get('/api/origin/admin/analytics')).status).toBe(403);
  });

  it('Project Manager (edit) saves and shares, but the Database edits and Analytics need manage', async () => {
    const pm = await as('project_manager');
    expect((await pm.post('/api/origin/configs').send({ name: 'Job', config: { zones: [] } })).status).toBe(201);
    expect((await pm.post('/api/origin/specs/speakers').send({ name: 'X' })).status).toBe(403);
    expect((await pm.put('/api/origin/specs/amplifiers/1').send({ price: 1 })).status).toBe(403);
    expect((await pm.delete('/api/origin/specs/speakers/1')).status).toBe(403);
    expect((await pm.post('/api/origin/datasheets/upload')).status).toBe(403);
    expect((await pm.get('/api/origin/admin/analytics')).status).toBe(403);
  });

  it('Admin (manage) has the app Super Admin powers', async () => {
    const admin = await as('admin');
    expect((await admin.post('/api/origin/specs/speakers').send({ name: 'New One' })).status).toBe(201);
    expect((await admin.get('/api/origin/admin/analytics')).status).toBe(200);
  });

  it('a lowered per-user level takes effect on the next request (ORG-052)', async () => {
    const admin = await as('admin');
    const pm = await as('project_manager');
    const user = (await db.execute(sql`select id from core.users where email = 'project_manager@example.com'`)).rows[0] as { id: string };
    expect((await pm.post('/api/origin/configs').send({ name: 'A', config: {} })).status).toBe(201);
    const set = await admin.put(`/api/admin/users/${user.id}/overrides`).send({ origin: 'view' });
    expect(set.status).toBe(200);
    expect((await pm.post('/api/origin/configs').send({ name: 'B', config: {} })).status).toBe(403);
  });
});

describe('catalog seed (ORG-053, A-ORG-20)', () => {
  it('seeds 134 speakers and 20 amplifiers once, in the app order', async () => {
    expect(await ensureOriginCatalog(db)).toEqual({ speakers: 0, amplifiers: 0 });
    const [first] = await db.select().from(originSpeakerSpecs).where(eq(originSpeakerSpecs.id, 1));
    expect(first!.name).toBe('10BP-IG-70V');
    const [amp1] = await db.select().from(originAmplifierSpecs).where(eq(originAmplifierSpecs.id, 1));
    expect([amp1!.model, amp1!.price]).toEqual(['ProA125.1', 914]);
    expect((await db.execute(sql`select count(*)::int as n from origin.speaker_specs`)).rows[0]).toEqual({ n: 134 });
  });

  it('fills amplifiers even when speakers already exist', async () => {
    await db.execute(sql`truncate origin.amplifier_specs restart identity`);
    expect(await ensureOriginCatalog(db)).toEqual({ speakers: 0, amplifiers: 20 });
  });
});

describe('builder catalog (ORG-044..047)', () => {
  it('lists speakers with the picker fields, category = series', async () => {
    const tech = await as('technician');
    const res = await tech.get('/api/origin/speakers');
    expect(res.body).toHaveLength(134);
    const pc60 = res.body.find((s: any) => s.name === 'PC60');
    expect(Object.keys(pc60).sort()).toEqual(['category', 'hasHiZ', 'hasLowZ', 'hiZTaps', 'id', 'name', 'powerWatts']);
    expect(pc60.hiZTaps[0]).toEqual({ voltage: '70V', wattage: 60 });
    const names = res.body.map((s: any) => s.name);
    expect(names).toEqual([...names].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it('lists amplifiers', async () => {
    const tech = await as('technician');
    const res = await tech.get('/api/origin/amplifiers');
    expect(res.body).toHaveLength(20);
    expect(res.body[0]).toEqual({ id: expect.any(String), name: 'ProA1000.1', dante: false, formFactor: '2RU', series: 'ProA 2RU Series' });
  });

  it('speaker specs with a datasheet link when a stored PDF matches (ORG-045, ORG-046)', async () => {
    const tech = await as('technician');
    const id = await speakerId('PC60');
    const none = await tech.get(`/api/origin/speakers/${id}/specs`);
    expect(none.body).toMatchObject({ name: 'PC60', powerWatts: 40, impedanceOhms: 8, datasheetUrl: null });
    await saveFile(db, { module: 'origin', entity: 'datasheet', filename: 'Pendant_PC60_1774193137286.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF-1.4 pc60') });
    await saveFile(db, { module: 'origin', entity: 'datasheet', filename: '0_Catalog.pdf', contentType: 'application/pdf', data: Buffer.from('%PDF-1.4 skip') });
    const withSheet = await tech.get(`/api/origin/speakers/${id}/specs`);
    expect(withSheet.body.datasheetUrl).toBe('/api/origin/speakers/datasheet/Pendant_PC60_1774193137286.pdf');
    const pdf = await tech.get(withSheet.body.datasheetUrl);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.body.toString()).toBe('%PDF-1.4 pc60');
    expect((await tech.get('/api/origin/speakers/datasheet/notes.txt')).status).toBe(400);
    expect((await tech.get('/api/origin/speakers/datasheet/..%2Fsecret.pdf')).status).toBe(400);
    expect((await tech.get('/api/origin/speakers/datasheet/missing.pdf')).status).toBe(404);
    expect((await tech.get('/api/origin/speakers/abc/specs')).status).toBe(400);
    expect((await tech.get('/api/origin/speakers/99999/specs')).status).toBe(404);
  });

  it('matches datasheets by name (+2) and series (+1) tokens with a minimum of 2', () => {
    const entries = datasheetEntries(['Pendant_PC60_123.pdf', 'Directional_D65_D85_9.pdf', '0_Overview.pdf', 'readme.txt']);
    expect(entries.map((e) => e.filename)).toEqual(['Pendant_PC60_123.pdf', 'Directional_D65_D85_9.pdf']);
    expect(findDatasheetForSpeaker('D65', 'Directional Collection', entries)).toBe('Directional_D65_D85_9.pdf');
    expect(findDatasheetForSpeaker('ZZ9', 'Nothing', entries)).toBeNull();
    expect(findDatasheetForSpeaker('PC60', '', [])).toBeNull();
  });
});

describe('calculator endpoint (ORG-001, ORG-002, ORG-042, ORG-043)', () => {
  it('returns the original engine result through the API', async () => {
    const tech = await as('technician');
    for (const c of golden.cases.slice(0, 20)) {
      const res = await tech.post('/api/origin/calculate/project').send(c.input);
      expect(res.status).toBe(200);
      expect(res.body).toEqual(c.expected);
    }
  });

  it('rejects malformed requests with the app messages', async () => {
    const tech = await as('technician');
    const bad = async (body: unknown) => (await tech.post('/api/origin/calculate/project').send(body as object)).body.error;
    expect(await bad({})).toBe('At least one zone with speaker groups is required');
    expect(await bad({ zones: [] })).toBe('At least one zone with speaker groups is required');
    expect(await bad({ zones: [{ speakerGroups: [] }] })).toBe('Each zone must have a name and speakerGroups array');
    expect(await bad({ zones: [{ name: 'Z' }] })).toBe('Each zone must have a name and speakerGroups array');
    expect(await bad({ zones: [zone('Z', [{ quantity: 1, impedanceMode: 'lowZ' }])] })).toBe('Each speaker group requires speakerId, quantity, and impedanceMode');
    expect(await bad({ zones: [zone('Z', [{ speakerId: '1', quantity: '2', impedanceMode: 'lowZ' }])] })).toBe('Each speaker group requires speakerId, quantity, and impedanceMode');
    expect(await bad({ zones: [zone('Z', [{ speakerId: '1', quantity: 2 }])] })).toBe('Each speaker group requires speakerId, quantity, and impedanceMode');
  });

  it('anything but "consolidation" is price mode; requireDante only when exactly true', async () => {
    const tech = await as('technician');
    const zones = [zone('Z', [{ speakerId: await speakerId('D65'), quantity: 2, impedanceMode: 'lowZ' }])];
    const weird = await tech.post('/api/origin/calculate/project').send({ zones, optimizeFor: 'cheap', requireDante: 'true' });
    const plain = await tech.post('/api/origin/calculate/project').send({ zones });
    expect(weird.body).toEqual(plain.body);
    expect(weird.body.requireDante).toBe(false);
    const dante = await tech.post('/api/origin/calculate/project').send({ zones, requireDante: true });
    expect(dante.body.amplifierRack[0].amplifierName).toBe('ProA125.1D');
  });

  it('find-amplifier and check-matching (API helpers kept, Q6 default)', async () => {
    const tech = await as('technician');
    const f = golden.findAmplifier[0];
    expect((await tech.post('/api/origin/calculate/find-amplifier').send(f.input)).body).toEqual(f.expected);
    expect((await tech.post('/api/origin/calculate/find-amplifier').send({ speakerId: '1' })).status).toBe(400);
    expect((await tech.post('/api/origin/calculate/find-amplifier').send({ speakerId: '1', quantity: 1, impedanceMode: 'x' })).body.error).toBe('impedanceMode must be lowZ or hiZ');
    const m = golden.checkMatching[0];
    expect((await tech.post('/api/origin/calculate/check-matching').send(m.input)).body).toEqual(m.expected);
    expect((await tech.post('/api/origin/calculate/check-matching').send({ ...m.input, amplifierId: '999' })).body.error).toBe('Speaker or amplifier not found');
    expect((await tech.post('/api/origin/calculate/check-matching').send({ speakerId: '1' })).status).toBe(400);
  });
});

describe('Database page (ORG-049..051) and no stale cache (A-ORG-14)', () => {
  it('admin adds, edits and deletes speakers; the builder sees changes at once', async () => {
    const admin = await as('admin');
    expect((await admin.post('/api/origin/specs/speakers').send({ name: '  ' })).body.error).toBe('Name is required');
    const created = await admin.post('/api/origin/specs/speakers').send({ name: ' Test Spk ', powerWatts: 50, impedanceOhms: 8, hasHiZ: true, hiZTaps: [{ wattage: 30, voltage: '70V' }] });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name: 'Test Spk', manufacturer: 'Origin Acoustics', hasLowZ: true, hasHiZ: true, series: '', category: '', notes: null });
    expect((await admin.get('/api/origin/speakers')).body.some((s: any) => s.name === 'Test Spk')).toBe(true);
    const updated = await admin.put(`/api/origin/specs/speakers/${created.body.id}`).send({ series: 'Lab', notes: 'n' });
    expect(updated.body).toMatchObject({ name: 'Test Spk', series: 'Lab', notes: 'n' });
    expect((await admin.get('/api/origin/speakers')).body.find((s: any) => s.name === 'Test Spk').category).toBe('Lab');
    expect((await admin.put('/api/origin/specs/speakers/99999').send({ name: 'x' })).status).toBe(404);
    expect((await admin.put('/api/origin/specs/speakers/abc').send({ name: 'x' })).body.error).toBe('Invalid id');
    expect((await admin.delete(`/api/origin/specs/speakers/${created.body.id}`)).body).toEqual({ success: true });
    expect((await admin.delete(`/api/origin/specs/speakers/${created.body.id}`)).status).toBe(404);
  });

  it('admin edits amplifier prices and the next calculation uses them', async () => {
    const admin = await as('admin');
    const amps = (await admin.get('/api/origin/specs/amplifiers')).body;
    expect(amps).toHaveLength(20);
    const a125 = amps.find((a: any) => a.model === 'ProA125.1');
    const zones = [zone('Z', [{ speakerId: await speakerId('D65'), quantity: 1, impedanceMode: 'lowZ' }])];
    expect((await admin.post('/api/origin/calculate/project').send({ zones })).body.totalCost).toBe(914);
    await admin.put(`/api/origin/specs/amplifiers/${a125.id}`).send({ price: 999 });
    expect((await admin.post('/api/origin/calculate/project').send({ zones })).body.totalCost).toBe(999);
  });

  it('admin adds and deletes amplifiers', async () => {
    const admin = await as('admin');
    expect((await admin.post('/api/origin/specs/amplifiers').send({})).body.error).toBe('Model is required');
    const created = await admin.post('/api/origin/specs/amplifiers').send({ model: 'ProA9000.2', lowZChannels: 4, price: 5000, wattsPerChannel8Ohm: 900, btlWatts8Ohm: 1800 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ model: 'ProA9000.2', manufacturer: 'Origin Acoustics', dante: false, btlWatts8Ohm: 1800, danteBaseModel: null });
    expect((await admin.post('/api/origin/specs/amplifiers').send({ model: 'ProA9000.2' })).status).toBe(409);
    expect((await admin.delete(`/api/origin/specs/amplifiers/${created.body.id}`)).body).toEqual({ success: true });
    expect((await admin.delete(`/api/origin/specs/amplifiers/${created.body.id}`)).status).toBe(404);
  });
});

describe('datasheet upload records (ORG-054)', () => {
  it('stores metadata for each uploaded file; lists and deletes', async () => {
    const admin = await as('admin');
    const up = await admin.post('/api/origin/datasheets/upload').field('type', 'amplifier')
      .attach('files', Buffer.from('%PDF-1.4'), { filename: 'a.pdf', contentType: 'application/pdf' })
      .attach('files', Buffer.from('png'), { filename: 'b.png', contentType: 'image/png' });
    expect(up.status).toBe(200);
    expect(up.body.results.map((r: any) => [r.filename, r.status])).toEqual([['a.pdf', 'completed'], ['b.png', 'completed']]);
    expect((await admin.post('/api/origin/datasheets/upload').attach('files', Buffer.from('x'), { filename: 'c.txt', contentType: 'text/plain' })).status).toBe(400);
    expect((await admin.post('/api/origin/datasheets/upload')).body.error).toBe('No files uploaded');
    const tech = await as('technician');
    const list = await tech.get('/api/origin/datasheets');
    expect(list.body.map((d: any) => [d.filename, d.type])).toEqual([['a.pdf', 'amplifier'], ['b.png', 'amplifier']]);
    expect((await admin.delete(`/api/origin/datasheets/${list.body[0].id}`)).body).toEqual({ success: true });
    expect((await admin.delete(`/api/origin/datasheets/${list.body[0].id}`)).status).toBe(404);
  });
});

describe('saved projects (ORG-061..066)', () => {
  it('saves, lists newest first with counts, updates, duplicates and deletes', async () => {
    const pm = await as('project_manager');
    const config = { zones: [zone('A', [{ speakerId: '1', quantity: 3 }, { speakerId: '2', quantity: 2 }]), zone('B', [{ speakerId: '3', quantity: 4 }])] };
    expect((await pm.post('/api/origin/configs').send({ name: '', config })).body.error).toBe('Name is required');
    expect((await pm.post('/api/origin/configs').send({ name: 'x' })).body.error).toBe('Config is required');
    const first = (await pm.post('/api/origin/configs').send({ name: ' Yacht ', config })).body;
    expect(first.name).toBe('Yacht');
    const second = (await pm.post('/api/origin/configs').send({ name: 'Second', config: { zones: [] } })).body;
    const list = (await pm.get('/api/origin/configs')).body;
    expect(list.map((c: any) => [c.name, c.zoneCount, c.speakerCount])).toEqual([['Second', 0, 0], ['Yacht', 2, 9]]);
    const upd = await pm.put(`/api/origin/configs/${first.id}`).send({ name: 'Yacht 2' });
    expect(upd.body.name).toBe('Yacht 2');
    expect((await pm.get('/api/origin/configs')).body[0].name).toBe('Yacht 2');
    const dup = await pm.post(`/api/origin/configs/${first.id}/duplicate`);
    expect(dup.status).toBe(201);
    expect(dup.body.name).toBe('Yacht 2 (Copy)');
    expect(dup.body.config).toEqual(config);
    expect((await pm.delete(`/api/origin/configs/${second.id}`)).body).toEqual({ success: true });
    expect((await pm.get('/api/origin/configs')).body).toHaveLength(2);
    expect((await pm.put('/api/origin/configs/abc').send({})).body.error).toBe('Invalid ID');
  });

  it('projects are private to their owner', async () => {
    const pm = await as('project_manager');
    const other = await as('project_manager', 'other@example.com');
    const mine = (await pm.post('/api/origin/configs').send({ name: 'Mine', config: { zones: [] } })).body;
    expect((await other.get('/api/origin/configs')).body).toEqual([]);
    expect((await other.put(`/api/origin/configs/${mine.id}`).send({ name: 'x' })).status).toBe(404);
    expect((await other.post(`/api/origin/configs/${mine.id}/duplicate`)).status).toBe(404);
    expect((await other.post(`/api/origin/configs/${mine.id}/share`)).status).toBe(404);
    expect((await other.delete(`/api/origin/configs/${mine.id}/share`)).status).toBe(404);
    expect((await other.delete(`/api/origin/configs/${mine.id}`)).status).toBe(404);
    const admin = await as('admin');
    expect((await admin.get('/api/origin/configs')).body).toEqual([]);
  });

  it('share link: 32-hex token, reused, public view, revoke (ORG-066, ORG-067)', async () => {
    const pm = await as('project_manager', 'pm@example.com', 'Pat Manager');
    const id = await speakerId('D65');
    const cfg = (await pm.post('/api/origin/configs').send({ name: 'Shared Job', config: { zones: [zone('Den', [{ speakerId: id, quantity: 2, impedanceMode: 'lowZ', tapWattage: null }])] } })).body;
    const s1 = (await pm.post(`/api/origin/configs/${cfg.id}/share`)).body.shareToken;
    expect(s1).toMatch(/^[0-9a-f]{32}$/);
    expect((await pm.post(`/api/origin/configs/${cfg.id}/share`)).body.shareToken).toBe(s1);
    expect((await pm.get('/api/origin/configs')).body[0].shareToken).toBe(s1);

    const guest = request(app);
    const pub = await guest.get(`/api/public/origin/shared/${s1}`).set('Origin', ORIGIN).set('Host', '127.0.0.1');
    expect(pub.status).toBe(200);
    expect(pub.body).toMatchObject({ name: 'Shared Job', ownerName: 'Pat Manager', config: cfg.config });
    const calc = await guest.post(`/api/public/origin/shared/${s1}/calculate`).set('Origin', ORIGIN).set('Host', '127.0.0.1').send({});
    expect(calc.status).toBe(200);
    expect(calc.body.amplifierRack[0].amplifierName).toBe('ProA125.1');
    expect((await guest.get('/api/public/origin/shared/short').set('Origin', ORIGIN).set('Host', '127.0.0.1')).body.error).toBe('Invalid share token');

    expect((await pm.delete(`/api/origin/configs/${cfg.id}/share`)).body).toEqual({ success: true });
    expect((await guest.get(`/api/public/origin/shared/${s1}`).set('Origin', ORIGIN).set('Host', '127.0.0.1')).status).toBe(404);
    expect((await guest.post(`/api/public/origin/shared/${s1}/calculate`).set('Origin', ORIGIN).set('Host', '127.0.0.1')).status).toBe(404);
  });

  it('the shared rack is calculated with the owner\'s wattage override and 100ft+ flag (A-ORG-11)', async () => {
    const pm = await as('project_manager');
    const osub = await speakerId('OSUB10');
    const d65 = await speakerId('D65');
    const zones = [
      zone('Low', [{ speakerId: osub, quantity: 2, impedanceMode: 'lowZ', tapWattage: null, loZWattage: 100 }]),
      zone('Far', [{ speakerId: d65, quantity: 6, impedanceMode: 'lowZ', tapWattage: null, longWireRun: true, loZWattage: null }]),
    ];
    const owner = (await pm.post('/api/origin/calculate/project').send({ zones, requireDante: false, optimizeFor: 'price' })).body;
    const cfg = (await pm.post('/api/origin/configs').send({ name: 'Override', config: { zones, result: owner } })).body;
    const token = (await pm.post(`/api/origin/configs/${cfg.id}/share`)).body.shareToken;
    const shared = (await request(app).post(`/api/public/origin/shared/${token}/calculate`).set('Origin', ORIGIN).set('Host', '127.0.0.1')).body;
    expect(shared).toEqual(owner);
    const without = (await pm.post('/api/origin/calculate/project').send({ zones: zones.map((z) => ({ ...z, speakerGroups: z.speakerGroups.map((g: any) => ({ ...g, loZWattage: null, longWireRun: false })) })) })).body;
    expect(shared).not.toEqual(without);

    // The builder saves its raw form values, so typed numbers are text; the shared view reads them as
    // numbers like the builder does (the app's shared page got a 400 and showed no rack).
    const asText = { zones: zones.map((z) => ({ ...z, speakerGroups: z.speakerGroups.map((g: any) => ({ ...g, quantity: String(g.quantity), loZWattage: g.loZWattage == null ? '' : String(g.loZWattage) })) })) };
    const cfg2 = (await pm.post('/api/origin/configs').send({ name: 'Typed', config: asText })).body;
    const token2 = (await pm.post(`/api/origin/configs/${cfg2.id}/share`)).body.shareToken;
    expect((await request(app).post(`/api/public/origin/shared/${token2}/calculate`).set('Origin', ORIGIN).set('Host', '127.0.0.1')).body).toEqual(owner);
    // ORG-064 as in the app: text quantities are joined, not added (bug listed for Ben).
    expect((await pm.get('/api/origin/configs')).body.find((c: any) => c.name === 'Typed').speakerCount).toBe('00206');
  });

  it('a view-level user can list own projects but not change them', async () => {
    const tech = await as('technician');
    const userId = ((await db.execute(sql`select id from core.users where email = 'technician@example.com'`)).rows[0] as { id: string }).id;
    const [row] = await db.insert(originSavedConfigs).values({ name: 'Before', config: { zones: [] }, userId }).returning();
    expect((await tech.get('/api/origin/configs')).body.map((c: any) => c.name)).toEqual(['Before']);
    expect((await tech.put(`/api/origin/configs/${row!.id}`).send({ name: 'x' })).status).toBe(403);
    expect((await tech.delete(`/api/origin/configs/${row!.id}`)).status).toBe(403);
    expect((await tech.post(`/api/origin/configs/${row!.id}/duplicate`)).status).toBe(403);
  });
});

describe('analytics (ORG-077)', () => {
  it('counts users and projects, top speakers and amplifiers, recent activity', async () => {
    const admin = await as('admin', 'admin@example.com', 'Ada Admin');
    const pm = await as('project_manager', 'pm@example.com', 'Pat Manager');
    const rack = (names: string[]) => ({ amplifierRack: names.map((amplifierName) => ({ amplifierName })) });
    await pm.post('/api/origin/configs').send({ name: 'P1', config: { zones: [zone('A', [{ speakerId: '5', quantity: 4 }, { speakerId: '7', quantity: 1 }])], result: rack(['ProA125.1', 'ProA250.2']) } });
    await pm.post('/api/origin/configs').send({ name: 'P2', config: { zones: [zone('A', [{ speakerId: '7', quantity: 6 }, { speakerId: '9' }])], result: rack(['ProA125.1']) } });
    await admin.post('/api/origin/configs').send({ name: 'P3', config: { zones: 'bad' } });
    const a = (await admin.get('/api/origin/admin/analytics')).body;
    expect(a).toMatchObject({ totalUsers: 2, totalProjects: 3, projectsThisMonth: 3 });
    // The app counts saved form values, which carry no speaker names, so the id is shown (as in the app).
    expect(a.topSpeakers).toEqual([{ id: '7', name: '7', count: 7 }, { id: '5', name: '5', count: 4 }, { id: '9', name: '9', count: 1 }]);
    expect(a.topAmplifiers).toEqual([{ model: 'ProA125.1', count: 2 }, { model: 'ProA250.2', count: 1 }]);
    expect(a.recentActivity.map((r: any) => [r.projectName, r.userName, r.email])).toEqual([
      ['P3', 'Ada Admin', 'admin@example.com'], ['P2', 'Pat Manager', 'pm@example.com'], ['P1', 'Pat Manager', 'pm@example.com'],
    ]);
  });
});

describe('spreadsheet import (ORG-081)', () => {
  it('parses the master spreadsheet columns like the app script', () => {
    expect([parseWatts('75W'), parseWatts(''), parseImpedanceOhms('8Ω'), parseImpedanceOhms('70V')]).toEqual([75, null, 8, null]);
    expect(parseHiZTaps('70V: 60W, 30W; 100V: 30W')).toEqual([{ wattage: 60, voltage: '70V' }, { wattage: 30, voltage: '70V' }, { wattage: 30, voltage: '100V' }]);
    expect(parseHiZTaps('70V: 50W (Sub), 25W (Sat)')).toEqual([{ wattage: 50, voltage: '70V Sub' }, { wattage: 25, voltage: '70V Sat' }]);
    expect(parseAmpChannels('4 x Lo-Z / 2 x Hi-Z')).toEqual({ lowZ: 4, hiZ: 2 });
  });

  it('replaces the catalog from an .xlsx file', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      { 'Model Name': 'S1', Series: 'Ser', Category: 'Cat', 'Power (W)': '60W', Impedance: '8Ω', 'Low-Z': 'Yes', 'Hi-Z': 'Yes', 'Hi-Z Taps': '70V: 30W, 15W', Subwoofer: 'No', 'Sensitivity (dB)': '88 dB' },
      { 'Model Name': 'Combo', 'Power (W)': '100W (Sub) / 50W (Sat)', Impedance: '4Ω (Sub) / 8Ω (Sat)', 'Low-Z': 'Yes', Subwoofer: 'Yes' },
      { 'Model Name': 'Dual', 'Power (W)': '40W', Impedance: '8Ω / 4Ω', 'Low-Z': 'Yes' },
      { 'Model Name': '' },
    ]), 'All Speakers');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
      { Model: 'ProA125.1', Series: 'ProA 1RU Series', 'Form Factor': '1RU', Channels: '2 x Lo-Z / 1 x Hi-Z', 'Price:': 914, 'Output Power @ 4Ω (per ch)': '2 x 60W', 'Output Power @ 8Ω (per ch)': '2 x 60W', 'Output Power Hi-Z (70V)': '1 x 125W' },
      { Model: 'ProA125.1D', Channels: '2 x Lo-Z / 1 x Hi-Z', 'Price:': 1183, 'Output Power @ 8Ω (BTL)': '1 x 250W' },
    ]), 'ProA Amplifiers');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    expect(await importOriginXlsx(db, buf)).toEqual({ speakers: 3, amplifiers: 2 });
    const spk = await db.select().from(originSpeakerSpecs).orderBy(originSpeakerSpecs.id);
    expect(spk.map((s) => [s.id, s.name, s.powerWatts, s.impedanceOhms, s.hasHiZ, s.isSubwoofer, s.notes])).toEqual([
      [1, 'S1', 60, 8, true, false, null],
      [2, 'Combo', 150, 4, false, true, 'Bi-amp Sub/Sat combo. Sub: 100W @ 4Ω, Sat: 50W @ 8Ω'],
      [3, 'Dual', 40, 4, false, false, 'Dual impedance: 8Ω / 4Ω'],
    ]);
    expect(spk[0]!.hiZTaps).toEqual([{ wattage: 30, voltage: '70V' }, { wattage: 15, voltage: '70V' }]);
    const amps = await db.select().from(originAmplifierSpecs).orderBy(originAmplifierSpecs.id);
    expect(amps.map((a) => [a.model, a.lowZChannels, a.hiZChannels, a.dante, a.danteBaseModel, a.price, a.wattsPerChannel8Ohm, a.wattsPerChannelHiZ, a.btlWatts8Ohm])).toEqual([
      ['ProA125.1', 2, 1, false, null, 914, 60, 125, null],
      ['ProA125.1D', 2, 1, true, 'ProA125.1', 1183, null, null, 250],
    ]);
    const bad = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(bad, XLSX.utils.json_to_sheet([{ a: 1 }]), 'Other');
    await expect(importOriginXlsx(db, XLSX.write(bad, { type: 'buffer', bookType: 'xlsx' }) as Buffer)).rejects.toThrow('All Speakers');
  });
});
