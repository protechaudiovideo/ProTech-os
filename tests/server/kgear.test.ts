// KGEAR Calculator inside ProTech OS (docs/features/kgear-calculator.md, KGR-001..033).
// The matching engine is the Replit app's file, unchanged: one test checks the file's hash, and the
// same-data comparison runs ProTech OS's engine and API on the cases in tests/server/fixtures/kgear-golden.json,
// which scripts/kgear-golden.ts made by running the Replit app's own engine (protech-kgear-calculator @ be66bd4).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { auditLog, kgearProjects, userPermissionOverrides, users } from '@shared/schema';
import * as engine from '../../server/kgear/engine';
import { kgearCases } from '../../scripts/kgear-golden';
import { buildProjectCsv } from '@/pages/kgear/csv';
import type { ProjectResult } from '@/pages/kgear/kgear-data';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const golden = JSON.parse(readFileSync('tests/server/fixtures/kgear-golden.json', 'utf8'));
const ours = kgearCases(engine);
const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

beforeEach(async () => {
  await resetDb();
  await createUser({ email: 'admin@example.com', role: 'admin' });
  await createUser({ email: 'pm@example.com', role: 'project_manager' }); // kgear: edit
  await createUser({ email: 'tech@example.com', role: 'technician' }); // kgear: edit (Ben, Dec 9: technicians save their own projects)
  // View-only KGEAR is still a level an admin can give someone: a technician with a per-user override.
  const viewer = await createUser({ email: 'viewer@example.com', role: 'technician' });
  await db.insert(userPermissionOverrides).values({ userId: viewer.id, module: 'kgear', level: 'view' });
  await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // kgear: none
});

describe('KGEAR engine: same answers as the Replit app', () => {
  it('is the Replit app’s kgear-engine.ts byte for byte', () => {
    const hash = createHash('sha256').update(readFileSync('server/kgear/engine.ts')).digest('hex');
    expect(hash).toBe('bf7d454bdb1747a0a5c138db5f47f6a3981f1550c4fca68f715dbe8d4dd6200a');
    expect(golden.source).toBe('kgear-engine.ts');
  });

  it('KGR-001/002/004: the same catalog (4 amplifiers, 21 speakers, 6 application types)', () => {
    expect(json(ours.catalog)).toEqual(golden.catalog);
    expect(engine.amplifiers.map((a) => `${a.name} ${a.channels}×${a.powerWatts}W @${a.minImpedance}Ω`)).toEqual([
      'GA201 2×125W @4Ω', 'GA41 4×150W @4Ω', 'GA43 4×750W @4Ω', 'GA46 4×1500W @4Ω',
    ]);
    expect(engine.speakers).toHaveLength(21);
    const byCat = (c: string) => engine.speakers.filter((s) => s.category === c).map((s) => s.name);
    expect(byCat('full-range')).toEqual(['GH4', 'GH8', 'GH12', 'GH412']);
    expect(byCat('subwoofer')).toEqual(['GS6', 'GU210', 'GS12', 'GS18', 'GS218']);
    expect(byCat('column')).toEqual(['GF22', 'GF42', 'GF82', 'GF162']);
    expect(byCat('ceiling')).toEqual(['GC3', 'GC6', 'GC6T', 'GC8', 'GC8T', 'GC8S']);
    expect(byCat('wall-mount')).toEqual(['GF4 / GF6', 'GG6']);
    expect(Object.fromEntries(engine.speakers.filter((s) => s.impedanceOptions).map((s) => [s.id, s.impedanceOptions]))).toEqual({ gh4: [4, 16], gf42: [8, 32], gf82: [16, 64], gf162: [8, 32] });
    expect(engine.applicationTypeOrder.map((k) => `${k} ${engine.applicationTypes[k].range.min}-${engine.applicationTypes[k].range.max}`)).toEqual([
      'speech 0.4-0.6', 'background-music 0.5-0.7', 'bar-restaurant 0.6-0.9', 'dj-dance 0.8-1.2', 'live-band 1-1.5', 'outdoor 0.9-1.3',
    ]);
  });

  it('KGR-005..010: every amplifier × speaker × application type matches (504 cases)', () => {
    expect(ours.match).toHaveLength(504);
    expect(json(ours.match)).toEqual(golden.match);
  });

  it('KGR-012: every speaker × count × application type recommends the same (756 cases, full answers by digest)', () => {
    expect(ours.recommend).toHaveLength(756);
    expect(json(ours.recommend)).toEqual(golden.recommend);
  });

  it('KGR-014..018: the same projects (12 hand-made, 2 above 500,000 combinations, 40 seeded random)', () => {
    expect(ours.projects).toHaveLength(52);
    expect(json(ours.projects)).toEqual(golden.projects);
  });

  it('KGR-005: speakers per channel = speaker Ω ÷ 4 Ω', () => {
    const ga41 = engine.amplifiers.find((a) => a.id === 'ga41')!;
    const max = (id: string, ohms?: number) => {
      const s = engine.speakers.find((x) => x.id === id)!;
      return engine.calculateMatch(ga41, { ...s, impedanceOptions: [ohms ?? s.impedanceOhms] }).map((m) => m.maxByImpedance)[0];
    };
    expect([max('gs6'), max('gc6'), max('gh8'), max('gh12'), max('gf82', 64)]).toEqual([1, 2, 4, 8, 16]);
    // Below the amp's minimum load there is no match at all.
    expect(engine.calculateMatch({ ...ga41, minImpedance: 8 }, engine.speakers.find((s) => s.id === 'gs6')!)).toEqual([]);
  });

  it('KGR-006/007: power per speaker and the recommended count (GA43 + GH8, bar)', () => {
    const [m] = engine.calculateMatch(engine.amplifiers.find((a) => a.id === 'ga43')!, engine.speakers.find((s) => s.id === 'gh8')!, 'bar-restaurant');
    // 750 W ÷ 4 speakers = 187.5 W (shown as 188), 62.5% of 300 W; floor(750 ÷ (0.6 × 300)) = 4, capped at 4.
    expect(m).toMatchObject({ impedanceSetting: 16, maxByImpedance: 4, recommended: 4, powerPerSpeakerAtMax: 188, powerRatioAtMax: 0.625, statusAtMax: 'optimal', statusAtRec: 'optimal', resultingOhmsAtMax: 4 });
    // GA41's 150 W can't give a 300 W speaker 60%: no recommendation.
    const [weak] = engine.calculateMatch(engine.amplifiers.find((a) => a.id === 'ga41')!, engine.speakers.find((s) => s.id === 'gh8')!, 'bar-restaurant');
    expect(weak).toMatchObject({ recommended: null, powerPerSpeakerAtMax: 38, powerRatioAtMax: 0.125, statusAtMax: 'not-recommended', statusAtRec: null });
  });

  it('KGR-008: status at the boundaries (speech: 40% target, half of it 20%)', () => {
    const amp = { ...engine.amplifiers[0]!, powerWatts: 100, minImpedance: 4 };
    const status = (speakerWatts: number) => {
      const spk = { ...engine.speakers.find((s) => s.id === 'gs6')!, powerWatts: speakerWatts, impedanceOhms: 4, impedanceOptions: undefined };
      return engine.calculateMatch(amp, spk, 'speech')[0]!.statusAtMax;
    };
    expect(status(250)).toBe('optimal'); // exactly 40%
    expect(status(251)).toBe('not-full-power');
    expect(status(500)).toBe('not-full-power'); // exactly 20%
    expect(status(501)).toBe('not-recommended');
    // "overpowered" and "distributed" are never produced (open question 1).
    const all = golden.match.flatMap((c: { result: engine.MatchResult[] }) => c.result.flatMap((m) => [m.statusAtMax, m.statusAtRec]));
    expect(new Set(all)).toEqual(new Set(['optimal', 'not-full-power', 'not-recommended', null]));
  });

  it('KGR-009: switchable speakers are tried at each setting, best status first', () => {
    const rank = { optimal: 0, 'not-full-power': 1, overpowered: 2, distributed: 3, 'not-recommended': 4 } as const;
    for (const s of engine.speakers.filter((x) => x.impedanceOptions)) {
      for (const amp of engine.amplifiers) {
        const results = engine.calculateMatch(amp, s, 'dj-dance');
        expect(results.map((r) => r.impedanceSetting).sort((a, b) => a - b)).toEqual(s.impedanceOptions);
        const ranks = results.map((r) => rank[r.statusAtRec ?? r.statusAtMax]);
        expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
      }
    }
  });

  it('KGR-010: 70V/100V speakers are not matched', () => {
    const r = engine.optimizeProject([{ name: 'Lobby', appType: 'speech', speakers: [{ speakerId: 'gc6t', count: 4 }, { speakerId: 'gc8t', count: 1 }] }]);
    expect(r.totalAmps).toBe(0);
    expect(r.warnings.map((w) => `${w.speakerName}: ${w.reason}`)).toEqual([
      'GC6T: 70V/100V speaker — not supported for direct amp matching',
      'GC8T: 70V/100V speaker — not supported for direct amp matching',
    ]);
    expect(engine.getAmpsForSpeaker('gc6t', 4)).toEqual([]);
  });
});

describe('KGEAR API', () => {
  it('KGR-001/002/003/004: catalog endpoints; the speaker list hides impedance numbers', async () => {
    const tech = await loggedIn('tech@example.com');
    const amps = await tech.get('/api/kgear/amplifiers');
    expect(amps.status).toBe(200);
    expect(amps.body).toEqual(golden.catalog.amplifiers);

    const spk = await tech.get('/api/kgear/speakers');
    expect(spk.status).toBe(200);
    expect(spk.body).toHaveLength(21);
    for (const s of spk.body) {
      expect(s).not.toHaveProperty('impedanceOhms');
      expect(s).not.toHaveProperty('impedanceOptions');
      expect(typeof s.impedance).toBe('string');
    }
    expect(spk.body.find((s: { id: string }) => s.id === 'gh4')).toMatchObject({ name: 'GH4', impedance: '4Ω – 16Ω selectable', powerWatts: 140, category: 'full-range' });

    const types = await tech.get('/api/kgear/application-types');
    expect(types.body).toEqual({ types: golden.catalog.applicationTypes, order: golden.catalog.applicationTypeOrder });
  });

  it('KGR-011: /match checks its inputs and falls back to bar-restaurant', async () => {
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/kgear/match?ampId=ga41')).body.error).toBe('ampId and speakerId are required');
    expect((await tech.get('/api/kgear/match?ampId=ga41')).status).toBe(400);
    const missing = await tech.get('/api/kgear/match?ampId=ga99&speakerId=gh8');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Amplifier or speaker not found');
    const ok = await tech.get('/api/kgear/match?ampId=ga41&speakerId=gf82&appType=speech');
    expect(ok.status).toBe(200);
    expect(ok.body.matches).toEqual(golden.match.find((c: { ampId: string; speakerId: string; appType: string }) => c.ampId === 'ga41' && c.speakerId === 'gf82' && c.appType === 'speech').result);
    const bogus = await tech.get('/api/kgear/match?ampId=ga41&speakerId=gf82&appType=karaoke');
    const bar = await tech.get('/api/kgear/match?ampId=ga41&speakerId=gf82&appType=bar-restaurant');
    expect(bogus.body).toEqual(bar.body);
  });

  it('KGR-012: /recommend checks the count', async () => {
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/kgear/recommend?speakerId=gc6')).body.error).toBe('speakerId and count are required');
    for (const count of ['0', '-3', 'abc']) {
      const r = await tech.get(`/api/kgear/recommend?speakerId=gc6&count=${count}`);
      expect(r.status).toBe(400);
      expect(r.body.error).toBe('count must be a positive number');
    }
    const ok = await tech.get('/api/kgear/recommend?speakerId=gc6&count=17&appType=background-music');
    expect(ok.status).toBe(200);
    expect(ok.body.recommendations).toEqual(json(engine.getAmpsForSpeaker('gc6', 17, 'background-music')));
    expect((await tech.get('/api/kgear/recommend?speakerId=nope&count=2')).body).toEqual({ recommendations: [] });
  });

  it('KGR-013: POST /project cleans its input the app’s way', async () => {
    const tech = await loggedIn('tech@example.com');
    expect((await tech.post('/api/kgear/project').send({})).body.error).toBe('zones array is required');
    expect((await tech.post('/api/kgear/project').send({ zones: [] })).status).toBe(400);
    const none = await tech.post('/api/kgear/project').send({ zones: [{ name: '', speakers: [{ speakerId: 'gc6', count: 2 }] }, { name: 'A', speakers: [] }, { name: 'B', speakers: [{ speakerId: 'gc6', count: '4' }, { speakerId: '', count: 2 }, { speakerId: 'gc6', count: 0 }] }] });
    expect(none.status).toBe(400);
    expect(none.body.error).toBe('No valid zones with speakers provided');

    const r = await tech.post('/api/kgear/project').send({
      zones: [
        { name: 'Dining', appType: 'karaoke', speakers: [{ speakerId: 'gc6', count: 8 }, { speakerId: 'gc8', count: '3' }] },
        { name: 'Skipped', speakers: [] },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body).toEqual(json(engine.optimizeProject([{ name: 'Dining', appType: 'bar-restaurant', speakers: [{ speakerId: 'gc6', count: 8 }] }])));
    expect(r.body.zones[0].appType).toBe('bar-restaurant');
  });

  it('KGR-014..018: the API gives the golden answer for every project case', async () => {
    const tech = await loggedIn('tech@example.com');
    for (const p of golden.projects as Array<{ label: string; zones: unknown[]; result: unknown }>) {
      const res = await tech.post('/api/kgear/project').send({ zones: p.zones });
      expect(res.status, p.label).toBe(200);
      expect(res.body, p.label).toEqual(p.result);
    }
  });
});

describe('KGEAR saved projects (KGR-023, KGR-024)', () => {
  const data = { zones: [{ name: 'Zone 1', appType: 'bar-restaurant', speakers: [{ speakerId: 'gh8', count: '6' }] }] };

  it('save, update, list (newest first), delete', async () => {
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/kgear/projects')).body).toEqual({ projects: [] });

    const a = await pm.post('/api/kgear/projects').send({ name: 'Smith bar', data });
    expect(a.status).toBe(200);
    expect(a.body.project).toMatchObject({ id: 1, name: 'Smith bar', data });
    expect(Object.keys(a.body.project).sort()).toEqual(['created_at', 'data', 'id', 'name', 'updated_at', 'user_id']);
    const b = await pm.post('/api/kgear/projects').send({ name: 'Jones patio' });
    expect(b.body.project.data).toEqual({});

    // Save on an existing project updates it and moves it to the top.
    const upd = await pm.put(`/api/kgear/projects/${a.body.project.id}`).send({ name: 'Smith bar v2', data: { zones: [] } });
    expect(upd.status).toBe(200);
    expect(upd.body.project).toMatchObject({ id: a.body.project.id, name: 'Smith bar v2', data: { zones: [] } });
    expect(new Date(upd.body.project.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(a.body.project.updated_at).getTime());
    const list = await pm.get('/api/kgear/projects');
    expect(list.body.projects.map((p: { name: string }) => p.name)).toEqual(['Smith bar v2', 'Jones patio']);

    expect((await pm.delete(`/api/kgear/projects/${b.body.project.id}`)).body).toEqual({ ok: true });
    expect((await pm.get('/api/kgear/projects')).body.projects).toHaveLength(1);
    expect((await pm.delete(`/api/kgear/projects/${b.body.project.id}`)).status).toBe(404);

    const actions = (await db.select().from(auditLog).where(eq(auditLog.module, 'kgear'))).map((r) => r.action);
    expect(actions).toEqual(['project.created', 'project.created', 'project.updated', 'project.deleted']);
  });

  it('checks the name and id like the app', async () => {
    const pm = await loggedIn('pm@example.com');
    const noName = await pm.post('/api/kgear/projects').send({ data });
    expect(noName.status).toBe(400);
    expect(noName.body.error).toBe('Project name is required');
    const id = (await pm.post('/api/kgear/projects').send({ name: 'X', data })).body.project.id;
    expect((await pm.put(`/api/kgear/projects/${id}`).send({ name: '' })).body.error).toBe('Project name is required');
    expect((await pm.put('/api/kgear/projects/abc').send({ name: 'Y' })).body.error).toBe('Invalid project ID');
    expect((await pm.delete('/api/kgear/projects/abc')).status).toBe(400);
    expect((await pm.put('/api/kgear/projects/999').send({ name: 'Y' })).body.error).toBe('Project not found');
  });

  it('each person sees and changes only their own projects', async () => {
    const pm = await loggedIn('pm@example.com');
    const admin = await loggedIn('admin@example.com');
    const mine = (await pm.post('/api/kgear/projects').send({ name: 'PM job', data })).body.project.id;
    await admin.post('/api/kgear/projects').send({ name: 'Admin job', data });

    expect((await pm.get('/api/kgear/projects')).body.projects.map((p: { name: string }) => p.name)).toEqual(['PM job']);
    expect((await admin.get('/api/kgear/projects')).body.projects.map((p: { name: string }) => p.name)).toEqual(['Admin job']);
    expect((await admin.put(`/api/kgear/projects/${mine}`).send({ name: 'Taken' })).status).toBe(404);
    expect((await admin.delete(`/api/kgear/projects/${mine}`)).status).toBe(404);
    const [row] = await db.select().from(kgearProjects).where(eq(kgearProjects.id, mine));
    expect(row!.name).toBe('PM job');
  });
});

describe('KGEAR access (KGR-025..030 replaced by ProTech OS login and roles)', () => {
  it('needs a login and KGEAR access; saving needs edit', async () => {
    const routes = ['/api/kgear/speakers', '/api/kgear/amplifiers', '/api/kgear/application-types', '/api/kgear/match?ampId=ga41&speakerId=gh8', '/api/kgear/recommend?speakerId=gh8&count=2', '/api/kgear/projects'];
    for (const r of routes) expect((await request(app).get(r)).status, r).toBe(401);
    expect((await request(app).post('/api/kgear/project').send({ zones: [] })).status).toBe(401);

    const va = await loggedIn('va@example.com'); // kgear: none
    for (const r of routes) expect((await va.get(r)).status, r).toBe(403);
    expect((await va.post('/api/kgear/project').send({ zones: [{ name: 'A', speakers: [{ speakerId: 'gh8', count: 2 }] }] })).status).toBe(403);

    const viewer = await loggedIn('viewer@example.com'); // kgear: view (override) — calculates, cannot save
    for (const r of routes) expect((await viewer.get(r)).status, r).toBe(200);
    expect((await viewer.post('/api/kgear/project').send({ zones: [{ name: 'A', speakers: [{ speakerId: 'gh8', count: 2 }] }] })).status).toBe(200);
    expect((await viewer.post('/api/kgear/projects').send({ name: 'Nope', data: {} })).status).toBe(403);
    expect((await viewer.put('/api/kgear/projects/1').send({ name: 'Nope' })).status).toBe(403);
    expect((await viewer.delete('/api/kgear/projects/1')).status).toBe(403);

    const tech = await loggedIn('tech@example.com'); // kgear: edit — saves their own projects
    expect((await tech.post('/api/kgear/projects').send({ name: 'Tech job', data: {} })).status).toBe(200);

    const pm = await loggedIn('pm@example.com'); // kgear: edit
    expect((await pm.post('/api/kgear/projects').send({ name: 'Yes', data: {} })).status).toBe(200);
    const admin = await loggedIn('admin@example.com'); // admin: manage
    expect((await admin.post('/api/kgear/projects').send({ name: 'Yes', data: {} })).status).toBe(200);

    // The app's own account routes are not part of ProTech OS.
    for (const r of ['/api/kgear/auth/me', '/api/kgear/admin/users', '/api/healthz', '/api/projects']) expect((await admin.get(r)).status, r).toBe(404);
  });

  it('cross-site writes are refused', async () => {
    const pm = await loggedIn('pm@example.com');
    const cross = await pm.raw.post('/api/kgear/projects').set('Origin', 'https://evil.example').send({ name: 'X', data: {} });
    expect(cross.status).toBe(403);
  });

  it('KGR-032: health check (now ProTech OS’s /api/health)', async () => {
    expect((await request(app).get('/api/health')).body).toEqual({ ok: true });
  });
});

describe('KGEAR agent tools for GrokBot (open question 5: kept)', () => {
  async function mint(email: string, scopes: string[]) {
    const admin = await loggedIn('admin@example.com');
    const [u] = await db.select().from(users).where(eq(users.email, email));
    return (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: u!.id, scopes })).body.token as string;
  }
  const call = (token: string, name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${token}`).send(body);

  it('kgear_match and kgear_recommend answer like /match and /recommend', async () => {
    const reader = await mint('tech@example.com', ['kgear:read']);
    const tools = ((await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${reader}`)).body as Array<{ name: string; access: string }>);
    expect(tools.filter((t) => t.name.startsWith('kgear_')).map((t) => `${t.name}:${t.access}`).sort()).toEqual([
      'kgear_calculate:read', 'kgear_catalog:read', 'kgear_design:read', 'kgear_designs:read', 'kgear_match:read', 'kgear_recommend:read',
    ]);

    const m = await call(reader, 'kgear_match', { ampId: 'ga43', speakerId: 'gh8', appType: 'bar-restaurant' });
    expect(m.status).toBe(200);
    expect(m.body.result.matches).toEqual(golden.match.find((c: { ampId: string; speakerId: string; appType: string }) => c.ampId === 'ga43' && c.speakerId === 'gh8' && c.appType === 'bar-restaurant').result);
    const r = await call(reader, 'kgear_recommend', { speakerId: 'gc6', count: 17, appType: 'background-music' });
    expect(r.body.result.recommendations).toEqual(json(engine.getAmpsForSpeaker('gc6', 17, 'background-music')));
    expect((await call(reader, 'kgear_recommend', { speakerId: 'gc6', count: '12' })).body.result.recommendations).toEqual(json(engine.getAmpsForSpeaker('gc6', 12)));

    const bad = await call(reader, 'kgear_recommend', { speakerId: 'gc6', count: 0 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('count must be a positive number');
    const missing = await call(reader, 'kgear_match', { ampId: 'ga99', speakerId: 'gh8' });
    expect(missing.status).toBe(404);

    // Through the MCP endpoint too.
    const listed = await request(app).post('/mcp').set('Authorization', `Bearer ${reader}`).set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    expect(listed.body.result.tools.map((t: { name: string }) => t.name)).toEqual(expect.arrayContaining(['kgear_match', 'kgear_recommend', 'kgear_catalog', 'kgear_designs', 'kgear_design', 'kgear_calculate']));
  });

  it('browses the public catalog, loads only owned drafts and calculates without changing them', async () => {
    const reader = await mint('tech@example.com', ['kgear:read']);
    const other = await mint('admin@example.com', ['kgear:write']);
    const tech = await loggedIn('tech@example.com');
    const zones = [{ name: 'Office', appType: 'speech', speakers: [{ speakerId: 'gh8', count: '4' }] }];
    const save = async (name: string) => (await tech.post('/api/kgear/projects').send({
      name, data: { zones, extra: 'private field' },
    }).expect(200)).body.project.id as number;
    const older = await save('Studio 1');
    const newer = await save('Studio 2');
    const catalog = (await call(reader, 'kgear_catalog', {}).expect(200)).body.result;
    expect(catalog.speakers).toEqual((await tech.get('/api/kgear/speakers').expect(200)).body);
    expect(catalog.amplifiers).toEqual(engine.amplifiers);
    expect(catalog.applicationTypes).toEqual(engine.applicationTypes);
    expect(JSON.stringify(catalog)).not.toMatch(/impedanceOhms|impedanceOptions/);
    expect((await call(reader, 'kgear_catalog', { query: 'GH8' }).expect(200)).body.result.speakers).toHaveLength(1);
    const page = (await call(reader, 'kgear_designs', { query: 'STUDIO', limit: 1 }).expect(200)).body.result;
    expect(page).toMatchObject({ designs: [{ id: newer }], nextOffset: 1 });
    expect(page.designs[0]).not.toHaveProperty('data');
    expect((await call(reader, 'kgear_designs', { offset: page.nextOffset }).expect(200)).body.result)
      .toMatchObject({ designs: [{ id: older }], nextOffset: null });
    expect((await call(reader, 'kgear_designs', { query: '%' }).expect(200)).body.result.designs).toEqual([]);
    expect((await call(other, 'kgear_designs', {}).expect(200)).body.result.designs).toEqual([]);
    await call(other, 'kgear_design', { id: newer }).expect(404);
    await call(reader, 'kgear_design', { id: newer, userId: 'other' }).expect(400);
    const draft = (await call(reader, 'kgear_design', { id: newer }).expect(200)).body.result;
    expect(draft.zones).toEqual(zones);
    expect(JSON.stringify(draft)).not.toContain('private field');
    const calculated = (await call(reader, 'kgear_calculate', { zones: draft.zones }).expect(200)).body.result;
    const numeric = [{ ...zones[0], speakers: [{ speakerId: 'gh8', count: 4 }] }];
    expect(calculated).toEqual((await tech.post('/api/kgear/project').send({ zones: numeric }).expect(200)).body);
    await call(reader, 'kgear_calculate', { zones: [{ ...zones[0], speakers: [{ speakerId: 'gh8', count: '513' }] }] }).expect(400);
    await call(reader, 'kgear_calculate', { zones: [{ ...zones[0], appType: 'typo' }] }).expect(400);
    expect((await call(reader, 'kgear_design', { id: newer }).expect(200)).body.result).toEqual(draft);
  });

  it('need the kgear:read scope and a user with KGEAR access', async () => {
    const other = await mint('tech@example.com', ['crm:read']);
    expect((await call(other, 'kgear_match', { ampId: 'ga43', speakerId: 'gh8' })).status).toBe(403);
    const noAccess = await mint('va@example.com', ['kgear:read']);
    const names = ((await request(app).get('/api/agent/tools').set('Authorization', `Bearer ${noAccess}`)).body as Array<{ name: string }>).map((t) => t.name);
    expect(names.some((n) => n.startsWith('kgear_'))).toBe(false);
    expect((await call(noAccess, 'kgear_recommend', { speakerId: 'gc6', count: 2 })).status).toBe(403);
  });
});

describe('KGR-022: CSV export text', () => {
  it('matches the app’s layout for a fixed project, and quotes commas, quotes and new lines', () => {
    const result = golden.projects[0].result as ProjectResult;
    const types = Object.fromEntries(Object.entries(engine.applicationTypes).map(([k, v]) => [k, { label: v.label }]));
    const when = new Date('2026-12-09T15:00:00Z');
    expect(buildProjectCsv(result, types, when)).toBe([
      'KGEAR Speaker Calculator — Project Configuration',
      `Generated ${when.toLocaleDateString()}`,
      '',
      'SYSTEM SUMMARY',
      'Total Zones,1',
      'Total Speakers,6',
      'Total Amplifiers,1',
      'Total System Power (W),3000',
      'Channels Used / Available,2 / 4',
      'Channel Utilization,50%',
      '',
      'ZONE BREAKDOWN',
      'Zone,Application Type,Speaker,Qty,Speaker Rated (W),Impedance (Ω),Amplifier,Amp W/Channel,Channels Used,Speakers/Channel,W/Speaker,Power Ratio,Status',
      'Bar,Bar / Restaurant,GH8,6,300,16,GA43,750,2,4,188,63%,Optimal',
      '',
      'AMPLIFIER RACK',
      'Amp #,Amplifier,W/Channel,Total Power (W),Channels Used,Total Channels,Zone,Speaker,Speaker Qty,Channels',
      '1,GA43,750,3000,2,4,Bar,GH8,6,2',
      '',
      'SHOPPING LIST',
      'Item,Quantity,Power/Channel (W),Specs',
      'GA43,1,750,4× 750W peak @ 4Ω / 2× 1500W peak @ 70/100V',
    ].join('\n'));

    const tricky = engine.optimizeProject([
      { name: 'Bar, "VIP"', appType: 'speech', speakers: [{ speakerId: 'gc6', count: 2 }] },
      { name: 'Line\nTwo', appType: 'speech', speakers: [{ speakerId: 'gc6t', count: 3 }] },
    ]) as unknown as ProjectResult;
    const csv = buildProjectCsv(tricky, types, when);
    expect(csv).toContain('\n"Bar, ""VIP""",Speech / Paging,GC6,2,');
    expect(csv.endsWith('WARNINGS\nZone,Speaker,Qty,Reason\n"Line\nTwo",GC6T,3,70V/100V speaker — not supported for direct amp matching')).toBe(true);
  });
});
