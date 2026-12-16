import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { intakes, notifications, timelineEvents, userPermissionOverrides } from '@shared/schema';
import { answerText, intakeAsText, isAnswered, progress, QUESTIONS, SECTIONS, SENSITIVE_IDS, TOTAL_QUESTIONS } from '@shared/intake/logic';
import { resetEnvCache } from '../../server/env';
import { rateLimit } from '../../server/lib/rate-limit';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const KEY = randomBytes(32).toString('base64');
beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = KEY;
  resetEnvCache();
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
});
beforeEach(async () => {
  await resetDb();
});

const pm = async () => {
  await createUser({ email: 'pm@example.com', role: 'project_manager', name: 'Pat' });
  return loggedIn('pm@example.com');
};

describe('the questionnaire (INT-009, INT-018, INT-019, INT-022)', () => {
  it('has the 15 sections and 189 questions of the Replit app, in order', () => {
    expect(SECTIONS.map((s) => s.id)).toEqual(['setup', 'access', 'schedule', 'parking', 'building', 'network', 'existing', 'permissions', 'logistics', 'equipment', 'credentials', 'comms', 'docs', 'risk', 'recon']);
    expect(SECTIONS.map((s) => s.questions.length)).toEqual([13, 12, 15, 9, 23, 17, 12, 9, 15, 14, 15, 9, 6, 10, 10]);
    expect(TOTAL_QUESTIONS).toBe(189);
    expect(QUESTIONS.get('budget_range')).toMatchObject({ type: 'select', sectionId: 'setup' });
    expect(QUESTIONS.get('quote_considerations')).toMatchObject({ type: 'textarea', sectionId: 'recon' });
  });

  it('counts an answer the same way the Replit app does', () => {
    const multi = QUESTIONS.get('scope_breadth')!;
    const select = QUESTIONS.get('project_type')!;
    expect(isAnswered(multi, { values: [] })).toBe(false);
    expect(isAnswered(multi, { other: '  ' })).toBe(false);
    expect(isAnswered(multi, { other: 'garage' })).toBe(true);
    expect(isAnswered(select, { value: '—' })).toBe(false);
    expect(isAnswered(select, { value: 'Other' })).toBe(true); // even with the box empty
    expect(isAnswered(select, { notes: 'call back' })).toBe(false); // notes never count
    expect(progress({ project_type: { value: 'Service / upgrade' }, scope_breadth: { values: ['Whole home'] } })).toEqual({ answered: 2, total: 189, pct: 1 });
  });

  it('copies as text in the Replit format, keeping what was typed for "Other" (audit A-INT-03)', () => {
    const text = intakeAsText('Lee residence', { project_type: { value: 'Other', other: 'Boat' }, scope_breadth: { values: ['Whole home'], other: 'dock' }, client_names: { value: 'Lee', notes: 'prefers text' } });
    expect(text.startsWith('elevate. — project intake\nproject: Lee residence\n\n01 — PROJECT SETUP\n\n')).toBe(true);
    expect(text).toContain('  Client name(s)\n    Lee\n    notes: prefers text\n');
    expect(text).toContain('  Project type\n    other: Boat\n');
    expect(text).toContain('  Scope breadth\n    Whole home · other: dock\n');
    expect(text).toContain('  Full site address\n    —\n');
    expect(answerText(QUESTIONS.get('project_type')!, { value: 'Other' })).toBe('Other');
  });

  it('treats codes and passwords as secrets', () => {
    for (const id of ['gate_code', 'entry_code', 'alarm_code', 'wifi_password', 'cred_wifi_password', 'cred_security_code']) expect(SENSITIVE_IDS.has(id)).toBe(true);
    expect(SENSITIVE_IDS.has('cred_handling')).toBe(false);
    expect(SENSITIVE_IDS.has('client_names')).toBe(false);
  });
});

describe('intakes on the server (INT-001..006, audit A-INT-02, A-INT-05..07)', () => {
  it('creates, renames, lists in creation order and deletes', async () => {
    const a = await pm();
    const first = await a.post('/api/intake/intakes').send({ name: '' });
    expect(first.body.name).toBe('untitled site');
    await a.post('/api/intake/intakes').send({ name: 'Lee residence' });
    await a.patch(`/api/intake/intakes/${first.body.id}`).send({ name: '   ' }); // blank rename is ignored
    expect((await a.get('/api/intake/intakes')).body.map((i: { name: string }) => i.name)).toEqual(['untitled site', 'Lee residence']);
    await a.patch(`/api/intake/intakes/${first.body.id}`).send({ name: 'Park residence' });
    expect((await a.get(`/api/intake/intakes/${first.body.id}`)).body.name).toBe('Park residence');
    expect((await a.delete(`/api/intake/intakes/${first.body.id}`)).status).toBe(200);
    expect((await a.get(`/api/intake/intakes/${first.body.id}`)).status).toBe(404);
  });

  it('saves per question, so two people on one intake keep each other\'s answers', async () => {
    const a = await pm();
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const b = await loggedIn('tech@example.com');
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee' });
    const one = await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { client_names: { value: 'Lee' } } });
    await b.patch(`/api/intake/intakes/${body.id}`).send({ answers: { pets: { values: ['Dog(s)'] } } });
    await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { client_names: { notes: 'two kids' } } });
    const got = (await a.get(`/api/intake/intakes/${body.id}`)).body;
    expect(got.answers).toEqual({ client_names: { value: 'Lee', notes: 'two kids' }, pets: { values: ['Dog(s)'] } });
    expect(got.version).toBeGreaterThan(one.body.version);
    await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { pets: null } });
    expect((await a.get(`/api/intake/intakes/${body.id}`)).body.answers.pets).toBeUndefined();
  });

  it('accepts any text and blanks (INT-015) but only known questions and real choices (A-INT-09, A-INT-11)', async () => {
    const a = await pm();
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee' });
    expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { target_start: { value: 'sometime in spring?' }, client_email: { value: '' } } })).status).toBe(200);
    expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { not_a_question: { value: 'x' } } })).status).toBe(400);
    expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { pets: { values: ['Llama'] } } })).status).toBe(400);
    expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { project_type: { value: 'Treehouse' } } })).status).toBe(400);
    expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { project_type: { value: 'Other', other: 'Treehouse' } } })).status).toBe(200);
  });

  it('linking a customer adds the intake to their timeline', async () => {
    const a = await pm();
    const c = await a.post('/api/crm/customers').send({ displayName: 'Lee Family' });
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee', customerId: c.body.id });
    const t = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, c.body.id));
    expect(t.map((e) => e.title)).toContain('Site intake started: Lee');
    expect((await a.get(`/api/intake/intakes/${body.id}`)).body.customerName).toBe('Lee Family');
  });
});

describe('codes and passwords (audit A-INT-01)', () => {
  it('are encrypted at rest and shown only with Intake edit', async () => {
    const a = await pm();
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee' });
    await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { alarm_code: { value: '4321' }, cred_wifi_password: { value: 'hunter22', notes: 'guest net too' }, client_names: { value: 'Lee' } } });
    const [raw] = await db.select().from(intakes).where(eq(intakes.id, body.id));
    expect(JSON.stringify(raw!.answers)).not.toContain('4321');
    expect(raw!.sealed).toBeTruthy();
    expect(raw!.sealed).not.toContain('hunter22');
    expect((await a.get(`/api/intake/intakes/${body.id}`)).body.answers.alarm_code).toEqual({ value: '4321' });

    const viewer = await createUser({ email: 'viewer@example.com', role: 'technician' });
    await db.insert(userPermissionOverrides).values({ userId: viewer.id, module: 'intake', level: 'view' });
    const v = (await (await loggedIn('viewer@example.com')).get(`/api/intake/intakes/${body.id}`)).body;
    expect(v.answers.alarm_code).toBeUndefined();
    expect(v.answers.client_names).toEqual({ value: 'Lee' });
    expect(v.secretsHidden).toBe(true);
  });

  it('cannot be saved without an encryption key; other answers still save', async () => {
    const a = await pm();
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee' });
    delete process.env.DATA_ENCRYPTION_KEY;
    resetEnvCache();
    try {
      const res = await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { gate_code: { value: '1234' } } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('not_configured');
      expect((await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { client_names: { value: 'Lee' } } })).status).toBe(200);
    } finally {
      process.env.DATA_ENCRYPTION_KEY = KEY;
      resetEnvCache();
    }
  });
});

describe('the client link (D-15)', () => {
  it('lets the client fill in everything but the PM recon section, and tells the sender', async () => {
    const pmUser = await createUser({ email: 'pm@example.com', role: 'project_manager' });
    const a = await loggedIn('pm@example.com');
    const { body } = await a.post('/api/intake/intakes').send({ name: 'Lee' });
    await a.patch(`/api/intake/intakes/${body.id}`).send({ answers: { quote_considerations: { value: 'tight budget' }, client_names: { value: 'Lee', notes: 'seems difficult' } } });
    const { url } = (await a.post(`/api/intake/intakes/${body.id}/link`)).body;
    const token = url.split('/i/')[1];
    const pub = await request(app).get(`/api/public/intake/${token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.sections).not.toContain('recon');
    expect(pub.body.answers).toEqual({ client_names: { value: 'Lee' } });
    expect(JSON.stringify(pub.body)).not.toContain('tight budget');
    expect(JSON.stringify(pub.body)).not.toContain('seems difficult'); // staff notes stay with staff
    expect((await request(app).patch(`/api/public/intake/${token}`).send({ answers: { client_names: { notes: 'x' } } })).status).toBe(400);
    await request(app).patch(`/api/public/intake/${token}`).send({ answers: { client_names: { clientNotes: 'Jo and Sam Lee' } } });
    await request(app).patch(`/api/public/intake/${token}`).send({ answers: { client_names: null } });
    expect((await a.get(`/api/intake/intakes/${body.id}`)).body.answers.client_names).toEqual({ notes: 'seems difficult' });

    expect((await request(app).patch(`/api/public/intake/${token}`).send({ answers: { alarm_code: { value: '9999' }, pets: { values: ['Cat(s)'] } } })).status).toBe(200);
    expect((await request(app).patch(`/api/public/intake/${token}`).send({ answers: { first_impressions: { value: 'hi' } } })).status).toBe(400);
    const staff = (await a.get(`/api/intake/intakes/${body.id}`)).body;
    expect(staff.answers).toMatchObject({ alarm_code: { value: '9999' }, pets: { values: ['Cat(s)'] } });
    expect(staff.clientUpdatedAt).toBeTruthy();
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, pmUser.id));
    expect(n).toMatchObject({ module: 'intake', title: 'A client is filling in their intake' });

    // A new link replaces the old one; turning it off ends access.
    const second = (await a.post(`/api/intake/intakes/${body.id}/link`)).body.url.split('/i/')[1];
    expect((await request(app).get(`/api/public/intake/${token}`)).status).toBe(404);
    await a.delete(`/api/intake/intakes/${body.id}/link`);
    expect((await request(app).get(`/api/public/intake/${second}`)).status).toBe(404);
  });

  it('is rate limited per address', async () => {
    await rateLimit(db, 'test', 2, 60_000);
    await rateLimit(db, 'test', 2, 60_000);
    await expect(rateLimit(db, 'test', 2, 60_000)).rejects.toMatchObject({ status: 429 });
  });
});

describe('access (INT-024 replaced by ProTech OS login)', () => {
  it('needs a login and Intake access', async () => {
    expect((await request(app).get('/api/intake/intakes')).status).toBe(401);
    const u = await createUser({ email: 'none@example.com', role: 'technician' });
    await db.insert(userPermissionOverrides).values({ userId: u.id, module: 'intake', level: 'none' });
    expect((await (await loggedIn('none@example.com')).get('/api/intake/intakes')).status).toBe(403);
    const viewer = await createUser({ email: 'viewer@example.com', role: 'technician' });
    await db.insert(userPermissionOverrides).values({ userId: viewer.id, module: 'intake', level: 'view' });
    expect((await (await loggedIn('viewer@example.com')).post('/api/intake/intakes').send({ name: 'x' })).status).toBe(403);
  });
});
