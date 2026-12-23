import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { dailyReports, engineeringRuns, photos, projects, userPermissionOverrides } from '@shared/schema';
import { engineeringField } from '@shared/schema/engineering-field';
import { items, projects as materials, productManuals } from '@shared/schema/projects';
import { localDate } from '../../server/lifecycle/store';
import { observationTick } from '../../server/engineering/observations';
import { configure } from '../../server/engineering/settings';
import { resetEnvCache } from '../../server/env';
import { savePhoto } from '../../server/photos/api';
import { createUser, db, loggedIn, resetDb } from './helpers';

const base = '/api/engineering/field/';
const ask = () => ({ requestId: randomUUID(), question: 'Can I connect the EA-300-LYNK to this zone?' });
const answer = 'Check the driver and exact output. Confirm the source signal.';
function response(status = 'completed') {
  return Response.json({
    status,
    usage: { input_tokens: 1200, output_tokens: 300, input_tokens_details: { cached_tokens: 500 } },
    output: [
      { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking…' }] },
      { type: 'message', status: 'completed', phase: 'final_answer', content: [{ type: 'output_text', text: answer }] },
    ],
  });
}
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  resetEnvCache();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture(monthlyLimit = 5) {
  const tech = await createUser({ email: 'tech@example.test', role: 'technician' });
  const actor = await loggedIn(tech.email);
  const [job, other] = await db
    .insert(projects)
    .values([{ name: 'Private Residence' }, { name: 'Other job' }])
    .returning();
  const [list] = await db
    .insert(materials)
    .values({ coreProjectId: job.id, name: 'Materials', wifiCurrentPassword: 'private-login' })
    .returning();
  await db.insert(items).values({
    projectId: list.id,
    brand: 'Episode',
    modelPartSku: 'EA-300-LYNK',
    itemName: 'Audio',
    location: 'Loft',
    serialMacIp: 'private-serial',
    comments: 'private-notes',
    qtyRequired: 1,
  });
  const mock = vi.fn(async (_url: string, _opts: RequestInit) => response());
  vi.stubGlobal('fetch', mock);
  await configure(db, { apiKey: 'sk-only-synthetic-research', enabled: true, monthlyLimit, auto: false });
  const photo = async (jobId: string, uploadId = randomUUID()) => {
    const image = async (width: number) => ({
      contentType: 'image/jpeg',
      data: await sharp({ create: { width, height: 70, channels: 3, background: 'red' } })
        .jpeg()
        .toBuffer(),
    });
    const saved = await savePhoto(db, {
      jobId,
      customerId: null,
      source: 'app',
      sourceRef: 'app:upload:' + uploadId,
      takenAt: new Date(),
      original: await image(140),
      annotated: await image(90),
      takenByUserId: tech.id,
    });
    return saved.photoId;
  };
  return { actor, tech, job, other, url: base + job.id, mock, photo };
}

it('keeps marked-up evidence private, binds it to the job and avoids duplicate charges after a dropped response', async () => {
  const { actor, job, other, url, mock, photo } = await fixture(2);
  const photoIds = [await photo(job.id), await photo(job.id)];
  await actor
    .post(base + other.id)
    .send({ ...ask(), photoIds })
    .expect(404);
  expect(mock).not.toHaveBeenCalled();
  const payload = { ...ask(), photoIds };
  const first = await actor.post(url).send(payload).expect(200);
  expect(first.body.answer).toBe(answer);
  await actor.post(url).send(payload).expect(200);
  await actor
    .post(url)
    .send({ ...payload, question: 'Changed' })
    .expect(409);
  expect(mock).toHaveBeenCalledOnce();
  const [endpoint, opts] = mock.mock.calls[0];
  const raw = String(opts.body);
  expect(endpoint).toBe('https://api.openai.com/v1/responses');
  expect(raw).toContain('Loft');
  expect(raw).not.toMatch(
    /Private Residence|private-login|private-serial|private-notes|web_search|previous_response_id/,
  );
  const body = JSON.parse(raw);
  expect(body.store).toBe(false);
  expect(body.tools).toBeUndefined();
  const content = body.input[0].content;
  expect(content).toHaveLength(3);
  expect((await sharp(Buffer.from(content[1].image_url.split(',')[1], 'base64')).metadata()).width).toBe(90);
  const [run] = await db.select().from(engineeringRuns);
  expect(run).toMatchObject({
    id: first.body.id,
    inputTokens: 1200,
    outputTokens: 300,
    cachedTokens: 500,
    costMicros: 17800,
    incomplete: false,
    searches: 0,
  });
  expect((await db.select().from(engineeringField))[0].modelNames).toEqual(['EA-300-LYNK']);
  await actor
    .post(base + other.id)
    .send({ ...ask(), parentId: first.body.id })
    .expect(404);
  await actor
    .post(url)
    .send({ ...ask(), question: 'What about zone two?', parentId: first.body.id })
    .expect(200);
  const followup = JSON.parse(String(mock.mock.calls[1][1].body));
  expect(followup.input[0].content).toHaveLength(1);
  expect(JSON.parse(followup.input[0].content[0].text).previous[0].answer.replace(/\s+/g, ' ')).toBe(answer);
  const capped = await actor.post(url).send(ask()).expect(200);
  expect(capped.body.error).toContain('monthly limit');
  expect(mock).toHaveBeenCalledTimes(2);
  expect(await db.select().from(engineeringRuns)).toHaveLength(2);
});

it('requires current field and photo access and never shares other technicians’ conversations', async () => {
  const { actor, tech, job, other, url, mock, photo } = await fixture();
  const id = await photo(job.id);
  await db.update(photos).set({ jobId: other.id }).where(eq(photos.id, id));
  await actor
    .post(url)
    .send({ ...ask(), photoIds: [id] })
    .expect(404);
  await db.insert(userPermissionOverrides).values({ userId: tech.id, module: 'photos', level: 'none' });
  await actor
    .post(base + other.id)
    .send({ ...ask(), photoIds: [id] })
    .expect(403);
  expect(mock).not.toHaveBeenCalled();
  const { body: turn } = await actor.post(url).send(ask()).expect(200);
  const person = await createUser({ email: 'another@example.test', role: 'technician' });
  const another = await loggedIn(person.email);
  expect((await another.get(url)).body.turns).toEqual([]);
  await another
    .post(url + '/' + turn.id + '/outcome')
    .send({ outcome: 'worked' })
    .expect(404);
  await another
    .post(url)
    .send({ ...ask(), parentId: turn.id })
    .expect(404);
  await db.insert(userPermissionOverrides).values({ userId: tech.id, module: 'projects', level: 'view' });
  await actor.get(url).expect(403);
  await actor.post(url).send(ask()).expect(403);
});

it('keeps failed paid receipts, rejects incomplete answers and requires explicit retry', async () => {
  const { actor, url, mock } = await fixture();
  mock.mockResolvedValueOnce(response('incomplete'));
  const input = ask();
  const { body } = await actor.post(url).send(input).expect(200);
  expect(body.answer).toBeNull();
  expect(body.error).toContain('No reliable answer');
  await actor.post(url).send(input).expect(200);
  expect(mock).toHaveBeenCalledOnce();
  expect((await db.select().from(engineeringRuns))[0]).toMatchObject({
    outcome: 'failed',
    costMicros: 17800,
    incomplete: true,
  });
});

it('appends only opted-in outcomes once, before or after a daily report, without firing purchasing or scope actions', async () => {
  const { actor, url, job, tech } = await fixture();
  const outcome = async (report: boolean, fix: string) => {
    const { body: turn } = await actor.post(url).send(ask()).expect(200);
    const endpoint = url + '/' + turn.id + '/outcome';
    const payload = { outcome: 'different', fix, report };
    await actor.post(endpoint).send(payload).expect(200);
    await actor.post(endpoint).send(payload).expect(200);
    await actor.post(endpoint).send({ outcome: 'worked' }).expect(409);
  };
  await outcome(false, 'Private outcome');
  await outcome(true, 'Moved cable');
  expect((await actor.get(url + '/notes')).body.notes).toHaveLength(1);
  expect(await db.select().from(dailyReports)).toHaveLength(0);
  const report = '/api/lifecycle/jobs/' + job.id + '/daily-reports';
  const manager = await createUser({ email: 'pm-report@example.test', role: 'project_manager' });
  const pm = await loggedIn(manager.email);
  const date = localDate();
  const pending = await pm.get(report + '/day').expect(200);
  expect(pending.body).toMatchObject({ noteCount:1, lead:null, revision:1 });
  expect(JSON.stringify(pending.body.notes)).not.toContain('Private outcome');
  expect((await pm.get('/api/lifecycle/daily-reports/missing')).body.missing).toContainEqual(
    expect.objectContaining({ jobId:job.id,leadName:null,noteCount:1 }));
  const assigned = await pm.put(report + '/lead').send({ date, revision: pending.body.revision, leadId: tech.id, attendeeIds: [tech.id] }).expect(200);
  const signed = { date, confirmed: true, decisions: { toOrder: 'none', changeOrders: 'none', scopeChanges: 'none' } };
  const { body } = await actor.post(report).send({ ...signed, revision: assigned.body.revision, done: 'Wired', notes: 'Original note' }).expect(201);
  expect(body.purchaseRequests).toEqual([]);
  expect(body.changeOrderLines).toEqual([]);
  await outcome(true, 'Reset port');
  const [saved] = await db.select().from(dailyReports);
  expect(saved.sections.notes).toContain('Original note');
  expect(saved.sections.notes).not.toContain('Private outcome');
  expect(saved.sections.notes.match(/Moved cable/g)).toHaveLength(1);
  expect(saved.sections.notes.match(/Reset port/g)).toHaveLength(1);
  const { revision } = (await actor.get(report + '/day')).body;
  await actor.post(report).send({ ...signed, revision, done: 'Updated', notes: saved.sections.notes }).expect(201);
  expect((await db.select().from(dailyReports))[0].sections.notes).toBe(saved.sections.notes);
});

it('resolves a queued capture only for its photographer on the original job and rejects removed media', async () => {
  const { actor, job, url, photo, other, mock } = await fixture();
  const uploadId = randomUUID();
  const id = await photo(job.id, uploadId);
  const body = { ids: [uploadId, randomUUID()] };
  expect(
    (
      await actor
        .post(url + '/uploads')
        .send(body)
        .expect(200)
    ).body,
  ).toEqual({ [uploadId]: id });
  expect(
    (
      await actor
        .post(base + other.id + '/uploads')
        .send(body)
        .expect(200)
    ).body,
  ).toEqual({});
  const user = await createUser({ email: 'different@example.test', role: 'technician' });
  const another = await loggedIn(user.email);
  expect(
    (
      await another
        .post(url + '/uploads')
        .send(body)
        .expect(200)
    ).body,
  ).toEqual({});
  await db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, id));
  expect(
    (
      await actor
        .post(url + '/uploads')
        .send(body)
        .expect(200)
    ).body,
  ).toEqual({});
  await actor
    .post(url)
    .send({ ...ask(), photoIds: [id] })
    .expect(404);
  expect(mock).not.toHaveBeenCalled();
});

it('links only exact-model guides and reuses a field issue as a deidentified warning, never a verified rule', async () => {
  const { actor, url, other, mock } = await fixture();
  await db.insert(productManuals).values(
    ['EA-300-LYNK', 'EA-300'].map((model) => ({
      name: 'Episode - ' + model + ' - Installation',
      fileName: '__link__',
      fileUrl: 'https://example.test/' + model,
    })),
  );
  const { body: turn } = await actor.post(url).send(ask()).expect(200);
  expect(turn.guides).toEqual([
    { title: 'Episode - EA-300-LYNK - Installation', url: 'https://example.test/EA-300-LYNK' },
  ]);
  await actor
    .post(url + '/' + turn.id + '/outcome')
    .send({ outcome: 'stuck', fix: 'No audio at private site #77' })
    .expect(200);
  await observationTick(db);
  const [list] = await db.insert(materials).values({ coreProjectId: other.id, name: 'Another job' }).returning();
  await db.insert(items).values({ projectId: list.id, brand: 'Episode', modelPartSku: 'EA-300-LYNK', qtyRequired: 1 });
  await actor
    .post(base + other.id)
    .send(ask())
    .expect(200);
  const prompt = String(mock.mock.calls[1][1].body);
  expect(prompt).toContain('Unconfirmed field report');
  expect(prompt).not.toContain('private site');
});
