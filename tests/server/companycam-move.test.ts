// CompanyCam move (docs/features/companycam-move.md CCM-xxx): every CompanyCam photo into ProTech OS, read-only on
// CompanyCam. A fake CompanyCam (server/datamove/companycam/fake.ts) answers every call in-process, and the Photos
// module's savePhoto / photoExists are replaced by an in-memory store (the real one is the Photos build's).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { and, eq, sql } from 'drizzle-orm';
import { apiTokens, auditLog, companycamPhotos, companycamProjects, companycamRuns, customers, projects as coreProjects, properties } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { runJob } from '../../server/platform/jobs';
import { CompanyCamClient, setCompanyCamFetch, tuning } from '../../server/datamove/companycam/client';
import { FAKE_TOKEN, FakeCompanyCam, imageBytes, type FakeData, type FakePhoto } from '../../server/datamove/companycam/fake';
import { captionText, startRun, stopRun, tick, tickWithLease } from '../../server/datamove/companycam/move';
import { continueCompanyCamMove, logCompanyCamCheck } from '../../server/datamove/companycam/build-check';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const store = vi.hoisted(() => ({ photos: new Map<string, any>(), failOnce: new Set<string>(), saves: 0 }));
vi.mock('../../server/photos/api', async () => {
  // The real Photos store (server/photos/api.ts), watched: each save is recorded, and a test can make one fail.
  const real = await vi.importActual<typeof import('../../server/photos/api')>('../../server/photos/api');
  return {
    savePhoto: async (db: any, input: any) => {
      store.saves++;
      if (store.failOnce.delete(input.sourceRef)) throw new Error('Storage is not answering.');
      const out = await real.savePhoto(db, input);
      store.photos.set(input.sourceRef, { id: out.photoId, ...input });
      return out;
    },
    // A test can mark a photo as already in Photos by putting it in the store first.
    photoExists: async (db: any, source: any, ref: string) => (source === 'companycam' && store.photos.has(ref)) || real.photoExists(db, source, ref),
  };
});

type Agent = Awaited<ReturnType<typeof loggedIn>>;
let ben: Agent;
let benId: string;
let fake: FakeCompanyCam;
const waits: number[] = [];
const T = 1_765_000_000;

function photos(projectId: string, n: number, extra: Partial<FakePhoto> = {}): FakePhoto[] {
  return Array.from({ length: n }, (_, i) => ({ id: `${projectId}-ph${i + 1}`, project_id: projectId, creator_id: 'u-2', creator_name: 'Mike Tech', captured_at: T - i * 60, ...extra }));
}

function data(): FakeData {
  return {
    company: { id: 'c-1', name: 'ProTech Audio & Video' },
    me: { id: 'u-1', first_name: 'Ben', last_name: 'Owner' },
    users: [{ id: 'u-1', first_name: 'Ben', last_name: 'Owner', email_address: 'ben@example.com' }, { id: 'u-2', first_name: 'Mike', last_name: 'Tech', email_address: 'mike@example.com' }],
    tags: [{ id: 't-1', display_value: 'Rough-in' }, { id: 't-2', display_value: 'Finished' }],
    projects: [
      { id: 'p-addr', name: 'Hartley Residence', address: { street_address_1: '12 Orchard Ln.', city: 'Chadds Ford', state: 'PA', postal_code: '19317' } },
      { id: 'p-name', name: 'Lakeview Dental - Waiting room TV', address: { street_address_1: '400 Lake Rd' } },
      { id: 'p-none', name: 'Mystery shed', archived: true, primary_contact: { name: 'Sam Nobody', phone_number: '(484) 555-0199' } },
      { id: 'p-two', name: 'Duplex', address: { street_address_1: '9 Twin Oaks Dr', postal_code: '19380' } },
    ],
    photos: [
      { id: 'a1', project_id: 'p-addr', creator_id: 'u-2', creator_name: 'Mike Tech', captured_at: T, description: 'Rack before', tags: ['Rough-in'], coordinates: { lat: 39.87, lon: -75.54 },
        comments: [{ id: 'cm-1', creator_name: 'Ben Owner', content: 'Label the patch panel', created_at: T + 100 }] },
      { id: 'a2', project_id: 'p-addr', creator_id: 'u-1', creator_name: 'Ben Owner', captured_at: T - 100, kinds: ['original', 'web', 'thumbnail', 'original_annotation'], tags: ['Rough-in', 'Finished'] },
      { id: 'a3', project_id: 'p-addr', captured_at: T - 200, status: 'deleted' },
      { id: 'n1', project_id: 'p-name', creator_id: 'u-9', creator_name: 'Former tech', captured_at: T - 300 },
      { id: 'x1', project_id: 'p-none', captured_at: T - 400 },
      { id: 'd1', project_id: 'p-two', captured_at: T - 500 },
    ],
  };
}

beforeAll(() => {
  process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  resetEnvCache();
  tuning.perMinute = 0;
  tuning.sleep = async (ms: number) => { waits.push(ms); };
});
afterAll(() => {
  delete process.env.DATA_ENCRYPTION_KEY;
  resetEnvCache();
  setCompanyCamFetch(null);
});

beforeEach(async () => {
  await resetDb();
  store.photos.clear();
  store.failOnce.clear();
  store.saves = 0;
  waits.length = 0;
  fake = new FakeCompanyCam(data());
  setCompanyCamFetch(fake.fetch);
  benId = (await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' })).id;
  ben = await loggedIn('ben@example.com');
  // The CRM: Hartley at the same address (written differently) with one job there, Lakeview Dental by name, and two
  // customers at the duplex's address.
  const [hartley, lake, twinA, twinB] = await db.insert(customers).values([
    { displayName: 'Dana Hartley' }, { displayName: 'Lakeview Dental' }, { displayName: 'Ann Twin' }, { displayName: 'Bob Twin' },
  ]).returning();
  const [prop] = await db.insert(properties).values([
    { customerId: hartley!.id, address1: '12 Orchard Lane', city: 'Chadds Ford', postalCode: '19317-1234' },
    { customerId: twinA!.id, address1: '9 Twin Oaks Drive', postalCode: '19380' },
    { customerId: twinB!.id, address1: '9 Twin Oaks Drive', postalCode: '19380' },
  ]).returning();
  await db.insert(coreProjects).values([
    { customerId: hartley!.id, propertyId: prop!.id, name: 'Whole-home audio', number: 'J-100' },
    { customerId: lake!.id, name: 'Waiting room', number: 'J-200' },
    { customerId: lake!.id, name: 'Exam rooms', number: 'J-201' },
  ]);
});

async function connectFake() {
  const res = await ben.put('/api/admin/datamove/companycam/connection').send({ token: FAKE_TOKEN });
  expect(res.status).toBe(200);
  return res;
}

/** Starts a run through the page and keeps ticking (as the page or the job would) until it is done. */
async function runAll(mode: 'dry_run' | 'import' | 'verify', opts: { budgetMs?: number; concurrency?: number; comments?: boolean; archiveUnmatched?: boolean } = {}) {
  let runId: number;
  if (opts.budgetMs !== undefined) {
    // Small budgets from the first call on (the page's start makes a 20 s call).
    runId = (await startRun(db, mode, { id: benId, name: 'Ben' }, { concurrency: opts.concurrency, comments: opts.comments, archiveUnmatched: opts.archiveUnmatched })).id;
  } else {
    const start = await ben.post('/api/admin/datamove/companycam/start').send({ mode, concurrency: opts.concurrency, comments: opts.comments, archiveUnmatched: opts.archiveUnmatched });
    expect(start.status).toBe(201);
    runId = start.body.run.id;
  }
  for (let i = 0; i < 2000; i++) {
    const [run] = await db.select().from(companycamRuns).where(eq(companycamRuns.id, runId));
    if (run!.status !== 'running') return run!;
    if (run!.phase === 'retry' && (run!.cursor as { waitingUntil?: string }).waitingUntil) {
      // Failed photos wait 1, 2, 4… minutes; the test does not.
      await db.update(companycamPhotos).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(companycamPhotos.status, 'failed'));
    }
    await tick(db, { budgetMs: opts.budgetMs ?? 60_000 });
  }
  throw new Error(`${mode} did not finish`);
}

const decisions = async () => Object.fromEntries((await db.select().from(companycamProjects)).map((p) => [p.ccId, p]));
const staticGets = () => fake.calls.filter((c) => c.startsWith('GET static.companycam.com'));

describe('CCM-001..004 the connection', () => {
  it('tests and seals a pasted token, shows the company, never sends the token back, and disconnects', async () => {
    const bad = await ben.put('/api/admin/datamove/companycam/connection').send({ token: 'wrong-token-0123456789abcdef' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('token_refused');
    const res = await connectFake();
    expect(res.body).toMatchObject({ connected: true, source: 'pasted', companyName: 'ProTech Audio & Video', userName: 'Ben Owner', hint: FAKE_TOKEN.slice(-4) });
    expect(JSON.stringify(res.body)).not.toContain(FAKE_TOKEN);
    const stored = await db.execute<{ sealed_token: string }>(sql`select sealed_token from datamove.companycam_connection`);
    expect(stored.rows[0]!.sealed_token).not.toContain(FAKE_TOKEN);
    const audits = await db.select().from(auditLog);
    expect(JSON.stringify(audits)).not.toContain(FAKE_TOKEN);
    expect((await ben.get('/api/admin/datamove/companycam')).body.connection).toMatchObject({ connected: true, companyName: 'ProTech Audio & Video' });
    const off = await ben.delete('/api/admin/datamove/companycam/connection');
    expect(off.body).toMatchObject({ connected: false, companyName: null });
    const refused = await ben.post('/api/admin/datamove/companycam/start').send({ mode: 'dry_run' });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('not_connected');
  });

  it('is admins only; a bot token cannot use the routes', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    expect((await tech.get('/api/admin/datamove/companycam')).status).toBe(403);
    expect((await tech.put('/api/admin/datamove/companycam/connection').send({ token: FAKE_TOKEN })).status).toBe(403);
  });
});

describe('CCM-010..029 dry run, matching and review', () => {
  it('counts projects, photos and users, estimates the size, matches projects, and reads only', async () => {
    await connectFake();
    const run = await runAll('dry_run');
    expect(run.status).toBe('done');
    expect(run.report).toMatchObject({
      company: 'ProTech Audio & Video', projects: 4, archivedProjects: 1, photos: 5, users: 2, tags: 2,
      match: { matched: 2, needsReview: 2, resolved: 0, skipped: 0 },
    });
    expect(run.report!.sampledPhotos).toBeGreaterThan(0);
    expect(run.report!.averageBytes).toBe(imageBytes('a1', 'original').length);
    expect(run.report!.estimatedBytes).toBe(imageBytes('a1', 'original').length * 5);
    expect(run.report!.notes.join(' ')).toMatch(/original_annotation/);
    // Only reads, and nothing stored.
    expect(fake.calls.every((c) => /^(GET|HEAD) /.test(c))).toBe(true);
    expect(store.saves).toBe(0);
    expect(await db.select().from(companycamPhotos)).toHaveLength(0);

    const d = await decisions();
    const [hartley] = await db.select().from(customers).where(eq(customers.displayName, 'Dana Hartley'));
    const [job] = await db.select().from(coreProjects).where(eq(coreProjects.number, 'J-100'));
    // By address ("12 Orchard Ln." = "12 Orchard Lane"), with the one job at that address.
    expect(d['p-addr']).toMatchObject({ decision: 'matched', method: 'address', customerId: hartley!.id, jobId: job!.id, ccPhotoCount: 2 });
    // By name ("Lakeview Dental - Waiting room TV" → Lakeview Dental); two jobs, neither named so: the customer only.
    expect(d['p-name']).toMatchObject({ decision: 'matched', method: 'name', jobId: null });
    // Two customers at the address: Ben picks.
    expect(d['p-two']).toMatchObject({ decision: 'needs_review', method: 'address' });
    expect(d['p-two']!.candidates).toHaveLength(2);
    expect(d['p-none']).toMatchObject({ decision: 'needs_review', note: expect.stringMatching(/No customer matches/) });
  });

  it('review: pick a customer and job, keep a project as its own customer, or skip it', async () => {
    await connectFake();
    await runAll('dry_run');
    const d = await decisions();
    const [ann] = await db.select().from(customers).where(eq(customers.displayName, 'Ann Twin'));
    const [lakeJob] = await db.select().from(coreProjects).where(eq(coreProjects.number, 'J-200'));
    // A job of another customer is refused.
    const wrong = await ben.post(`/api/admin/datamove/companycam/projects/${d['p-two']!.id}/resolve`).send({ action: 'customer', customerId: ann!.id, jobId: lakeJob!.id });
    expect(wrong.status).toBe(400);
    const pick = await ben.post(`/api/admin/datamove/companycam/projects/${d['p-two']!.id}/resolve`).send({ action: 'customer', customerId: ann!.id });
    expect(pick.body).toMatchObject({ decision: 'resolved', customerId: ann!.id, jobId: null });
    const own = await ben.post(`/api/admin/datamove/companycam/projects/${d['p-none']!.id}/resolve`).send({ action: 'new_customer' });
    expect(own.body.decision).toBe('new_customer');
    const [made] = await db.select().from(customers).where(eq(customers.id, own.body.customerId));
    expect(made).toMatchObject({ displayName: 'Sam Nobody', phone: '(484) 555-0199', source: 'companycam' });
    // The review list is empty now; the projects list shows the picks with the customer's name.
    const review = await ben.get('/api/admin/datamove/companycam/projects?view=review');
    expect(review.body.total).toBe(0);
    const all = await ben.get('/api/admin/datamove/companycam/projects?view=matched');
    expect(all.body.items.map((i: any) => [i.ccId, i.customerName]).sort()).toEqual([
      ['p-addr', 'Dana Hartley'], ['p-name', 'Lakeview Dental'], ['p-none', 'Sam Nobody'], ['p-two', 'Ann Twin'],
    ]);
    const skip = await ben.post(`/api/admin/datamove/companycam/projects/${d['p-two']!.id}/resolve`).send({ action: 'skip' });
    expect(skip.body.decision).toBe('skipped');
    // The picker finds customers by name or address, with their jobs.
    const found = await ben.get('/api/admin/datamove/companycam/customers?q=orchard');
    expect(found.body.items).toEqual([expect.objectContaining({ name: 'Dana Hartley', jobs: [expect.objectContaining({ name: 'J-100 Whole-home audio' })] })]);
  });
});

describe('CompanyCam recovery', () => {
  it('archives unmatched projects by source ID, never rematches them or creates clients, and preserves skips and existing assignments', async () => {
    await connectFake();
    await runAll('import');
    const before = await decisions();
    const skip = await ben.post(`/api/admin/datamove/companycam/projects/${before['p-two']!.id}/resolve`).send({ action: 'skip' });
    expect(skip.status).toBe(200);
    // Now even the unresolved project would be a match by name. Recovery must not use it.
    await db.insert(customers).values({ displayName: 'Mystery shed' });
    fake.data.projects.push({ id: 'elsewhere', name: 'Lakeview Dental', status: 'archived' }, { id: 'trash', name: 'Trash', status: 'deleted' });
    fake.data.photos.push(...photos('elsewhere', 1), ...photos('trash', 1), ...photos('p-addr', 1));
    store.failOnce.add('companycam:photo:x1');
    const run = await runAll('import', { budgetMs: 10, archiveUnmatched: true });
    expect(run.status).toBe('done');
    expect(run.counts.retried).toBe(1);
    const after = await decisions();
    expect(after['p-addr']).toMatchObject({ customerId: before['p-addr']!.customerId, jobId: before['p-addr']!.jobId });
    expect(store.photos.get('companycam:photo:p-addr-ph1')).toMatchObject({ customerId: before['p-addr']!.customerId, jobId: before['p-addr']!.jobId });
    expect(after['p-none']).toMatchObject({ decision: 'unassigned', archived: true, verifiedCcCount: 1, verifiedLocalCount: 1 });
    expect(after.elsewhere).toMatchObject({ decision: 'unassigned', archived: true, customerId: null, jobId: null });
    expect(after.trash).toBeUndefined();
    expect(after['p-two']!.decision).toBe('skipped');
    expect(store.photos.has('companycam:photo:d1')).toBe(false);
    expect(store.photos.get('companycam:photo:x1')).toMatchObject({
      jobId: null, customerId: null, extra: { companycam: { projectId: 'p-none', projectName: 'Mystery shed', projectArchived: true } },
    });
    expect(store.photos.get('companycam:photo:elsewhere-ph1')).toMatchObject({ jobId: null, customerId: null });
    expect(await db.select().from(customers)).toHaveLength(5);
    expect(await db.select().from(coreProjects)).toHaveLength(3);
    // A regular import does not extend recovery. An explicit rerun catches new photos without duplicates.
    fake.data.photos.push(...photos('p-none', 1));
    await runAll('import');
    expect((await decisions())['p-none']!.decision).toBe('unassigned');
    expect(store.photos.has('companycam:photo:p-none-ph1')).toBe(false);
    const again = await runAll('import', { archiveUnmatched: true });
    expect(again.counts.copied).toBe(1);
    expect(store.photos.get('companycam:photo:p-none-ph1')).toMatchObject({ jobId: null, customerId: null });
  });

  it('refuses automatic starts and opt-in outside import', async () => {
    await connectFake();
    await expect(startRun(db, 'import', { id: null, name: 'Build' }, { archiveUnmatched: true })).rejects.toThrow(/explicit admin import/);
    await expect(startRun(db, 'verify', { id: benId, name: 'Ben' }, { archiveUnmatched: true })).rejects.toThrow(/explicit admin import/);
    expect(await db.select().from(companycamRuns)).toHaveLength(0);
  });

  it('continues past capped short project pages, and fails safely on repeated pages', async () => {
    await connectFake();
    let repeat = false;
    setCompanyCamFetch((raw, req) => {
      const url = new URL(raw);
      if (url.pathname === '/v2/projects') {
        url.searchParams.set('per_page', '2');
        if (repeat) url.searchParams.set('page', '1');
      }
      return fake.fetch(url.href, req);
    });
    expect((await runAll('dry_run')).report!.projects).toBe(4);
    repeat = true;
    const run = await runAll('import', { archiveUnmatched: true, budgetMs: 5 });
    expect(run.status).toBe('failed');
    expect(run.error).toMatch(/repeated/);
    expect(store.saves).toBe(0);
  });

  it('limits strict original checks to known image hosts without redirects or credentials', async () => {
    const cdn = 'https://static.companycam.com';
    const fetch = vi.fn(async (_url: string, req?: RequestInit) => {
      expect(req?.redirect).toBe('error');
      expect(new Headers(req?.headers).has('authorization')).toBe(false);
      return new Response('original');
    });
    setCompanyCamFetch(fetch);
    const client = new CompanyCamClient(FAKE_TOKEN, { strictOriginals: true });
    for (const url of [cdn + '.example.org/file', cdn + ':123/file', 'https://name@static.companycam.com/file']) {
      await expect(client.download(url)).rejects.toThrow(/unexpected image host/);
    }
    expect(fetch).not.toHaveBeenCalled();
    await expect(client.download('https://img.companycam.com.example.org/file')).rejects.toThrow(/unexpected image host/);
    await client.download(cdn + '/file');
    await client.download('https://img.companycam.com/file');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe('CCM-030..042 the import', () => {
  it('copies every photo of the matched projects with its sizes, tags, comments, author, place and time', async () => {
    await connectFake();
    const run = await runAll('import', { concurrency: 3 });
    expect(run.status).toBe('done');
    expect(fake.calls.every((c) => /^(GET|HEAD) /.test(c))).toBe(true);
    // p-addr (2 active photos, 1 deleted) and p-name (1); the review ones wait.
    expect([...store.photos.keys()].sort()).toEqual(['companycam:photo:a1', 'companycam:photo:a2', 'companycam:photo:n1']);
    const a1 = store.photos.get('companycam:photo:a1');
    const [hartley] = await db.select().from(customers).where(eq(customers.displayName, 'Dana Hartley'));
    const [job] = await db.select().from(coreProjects).where(eq(coreProjects.number, 'J-100'));
    expect(a1).toMatchObject({
      source: 'companycam', customerId: hartley!.id, jobId: job!.id, caption: 'Rack before', tags: ['Rough-in'], lat: 39.87, lng: -75.54,
      takenByName: 'Mike Tech', takenAt: new Date(T * 1000), annotated: null,
    });
    expect(a1.original.data.equals(imageBytes('a1', 'original'))).toBe(true);
    expect(a1.display.data.equals(imageBytes('a1', 'web'))).toBe(true);
    expect(a1.thumbnail.data.equals(imageBytes('a1', 'thumbnail'))).toBe(true);
    expect(a1.extra.comments).toEqual([{ author: 'Ben Owner', text: 'Label the patch panel', at: new Date((T + 100) * 1000).toISOString() }]);
    expect(a1.extra.companycam).toMatchObject({ photoId: 'a1', projectId: 'p-addr', md5Matches: true });
    const a2 = store.photos.get('companycam:photo:a2');
    expect(a2.annotated.data.equals(imageBytes('a2', 'original_annotation'))).toBe(true);
    expect(a2.tags).toEqual(['Finished', 'Rough-in']);
    expect(a2.takenByUserId).toBe(benId); // CompanyCam user matched to the ProTech OS account by email
    expect(store.photos.get('companycam:photo:n1')).toMatchObject({ takenByName: 'Former tech', takenByUserId: null, jobId: null });
    // Tags were read by tag (plus a two-photo check), not one call per photo; comments one call per photo.
    expect(fake.calls.filter((c) => /\/photos\/[^/]+\/tags/.test(c)).length).toBe(2);
    expect(fake.calls.filter((c) => /\/comments/.test(c)).length).toBe(3);
    expect(run.counts).toMatchObject({ copied: 3, skipped: 1, projectsDone: 2, verifiedProjects: 2 });
    expect(run.counts.failed ?? 0).toBe(0);
    expect(run.counts.bytes).toBeGreaterThan(0);
    const totals = (await ben.get('/api/admin/datamove/companycam')).body;
    expect(totals.photos).toMatchObject({ copied: 3, skipped: 1, failed: 0, withWarnings: 0 });
    expect(totals.projects).toMatchObject({ done: 2, verified: 2, mismatched: 0, needsReview: 2 });
  });

  it('is idempotent: importing again downloads nothing and stores nothing twice', async () => {
    await connectFake();
    await runAll('import');
    const firstDownloads = staticGets().length;
    expect(firstDownloads).toBe(3 + 3 + 4); // a1, n1: original/web/thumbnail; a2 also the marked-up one
    fake.calls.length = 0;
    const saves = store.saves;
    const again = await runAll('import');
    expect(again.status).toBe('done');
    expect(staticGets()).toHaveLength(0);
    expect(store.saves).toBe(saves);
    expect(store.photos.size).toBe(3);
  });

  it('a photo already in Photos is not downloaded (photoExists)', async () => {
    await connectFake();
    store.photos.set('companycam:photo:n1', { id: 'already' });
    const run = await runAll('import');
    expect(run.counts).toMatchObject({ copied: 2, alreadyHere: 1 });
    expect(staticGets().some((c) => c.includes('/n1/'))).toBe(false);
  });

  it('pages through big projects (cursor pages, or offset pages when CompanyCam sends no cursor)', async () => {
    fake.data.photos.push(...photos('p-addr', 250));
    await connectFake();
    const run = await runAll('import', { comments: false });
    expect(run.status).toBe('done');
    expect(store.photos.size).toBe(253);
    expect(fake.calls.some((c) => /p-addr\/photos\?per_page=100&after=/.test(c))).toBe(true);
    expect(fake.calls.some((c) => /\/comments/.test(c))).toBe(false); // comments switched off

    // Without cursor headers: page=2, page=3…
    fake.data.photos.push(...photos('p-name', 120));
    fake.cursorHeaders = false;
    fake.calls.length = 0;
    const second = await runAll('import', { comments: false });
    expect(second.status).toBe('done');
    expect(fake.calls.some((c) => /p-name\/photos\?page=2&per_page=100/.test(c))).toBe(true);
    expect(store.photos.size).toBe(373);
  });

  it('waits when CompanyCam says 429 with Retry-After, and carries on', async () => {
    await connectFake();
    fake.throttle = { n: 3, retryAfter: 2 };
    const run = await runAll('import');
    expect(run.status).toBe('done');
    expect(waits.filter((w) => w === 2000).length).toBeGreaterThanOrEqual(3);
    expect(run.counts.rateLimited).toBeGreaterThanOrEqual(3);
    expect(store.photos.size).toBe(3);
  });

  it('a Retry-After longer than the call pauses the run until it is over', async () => {
    await connectFake();
    const run = await startRun(db, 'import', { id: benId, name: 'Ben' });
    fake.throttle = { n: 1, retryAfter: 600 };
    const r = await tick(db, { budgetMs: 30_000 });
    expect(r.message).toMatch(/slow down/);
    const [row] = await db.select().from(companycamRuns).where(eq(companycamRuns.id, run.id));
    expect(row!.status).toBe('running');
    // Nothing is sent to CompanyCam until the pause is over.
    const before = fake.calls.length;
    expect((await tick(db, { budgetMs: 30_000 })).message).toMatch(/continuing in/);
    expect(fake.calls.length).toBe(before);
  });

  it('resumes exactly where a stopped call left off, never downloading a stored photo again', async () => {
    fake.data.photos.push(...photos('p-addr', 40));
    await connectFake();
    // Tiny budgets: each call does at least one photo, then stops.
    const run = await runAll('import', { budgetMs: 1, concurrency: 2, comments: false });
    expect(run.status).toBe('done');
    expect(run.ticks).toBeGreaterThan(5);
    expect(store.photos.size).toBe(43);
    const originals = staticGets().filter((c) => c.endsWith('/original.jpg'));
    expect(originals.length).toBe(new Set(originals).size); // every original downloaded once

    // Stopped in the middle, then imported again: carries on from the project's cursor.
    fake.data.photos.push(...photos('p-name', 30));
    await startRun(db, 'import', { id: benId, name: 'Ben' }, { comments: false });
    for (let i = 0; i < 100 && store.photos.size < 50; i++) await tick(db, { budgetMs: 1 });
    const stop = await ben.post('/api/admin/datamove/companycam/stop').send({});
    expect(stop.body.run.status).toBe('stopped');
    const midway = store.photos.size;
    expect(midway).toBeGreaterThan(43);
    expect(midway).toBeLessThan(73);
    fake.calls.length = 0;
    const resumed = await runAll('import', { comments: false });
    expect(resumed.status).toBe('done');
    expect(store.photos.size).toBe(73);
    expect(staticGets().filter((c) => c.endsWith('/original.jpg'))).toHaveLength(73 - midway);
  });

  it('records failures, retries them later with fresh links, and gives up after five tries', async () => {
    await connectFake();
    fake.brokenOriginals.set('a1', 404);
    store.failOnce.add('companycam:photo:a2');
    const start = await ben.post('/api/admin/datamove/companycam/start').send({ mode: 'import' });
    expect(start.status).toBe(201);
    // Run to the retry phase, where it waits for the failed photos' time.
    for (let i = 0; i < 50; i++) {
      const [run] = await db.select().from(companycamRuns).where(eq(companycamRuns.id, start.body.run.id));
      if (run!.phase === 'retry') break;
      await tick(db, { budgetMs: 60_000 });
    }
    const failed = await db.select().from(companycamPhotos).where(eq(companycamPhotos.status, 'failed'));
    expect(failed.map((f) => f.ccId).sort()).toEqual(['a1', 'a2']);
    expect(failed.every((f) => f.nextAttemptAt! > new Date())).toBe(true);
    const a1 = failed.find((f) => f.ccId === 'a1')!;
    expect(a1.lastError).toMatch(/404/);
    // An old link is read again once (GET /photos/a1) before giving up on this try.
    expect(fake.calls.some((c) => c.includes('/v2/photos/a1?') || c.endsWith('/v2/photos/a1'))).toBe(true);
    const list = await ben.get('/api/admin/datamove/companycam/failed');
    expect(list.body.items.map((i: any) => i.ccId).sort()).toEqual(['a1', 'a2']);
    const tickMsg = await tick(db, { budgetMs: 60_000 });
    expect(tickMsg.message).toMatch(/Waiting/);
    // a2's storage problem is gone; a1 stays broken until its fifth try.
    const run = await (async () => {
      for (let i = 0; i < 50; i++) {
        const [r] = await db.select().from(companycamRuns).where(eq(companycamRuns.id, start.body.run.id));
        if (r!.status !== 'running') return r!;
        await db.update(companycamPhotos).set({ nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(companycamPhotos.status, 'failed'));
        await tick(db, { budgetMs: 60_000 });
      }
      throw new Error('not finished');
    })();
    expect(run.status).toBe('done');
    expect(store.photos.has('companycam:photo:a2')).toBe(true);
    const [still] = await db.select().from(companycamPhotos).where(eq(companycamPhotos.ccId, 'a1'));
    // Five tries in the retry pass (the final check tries once more).
    expect(still!.status).toBe('failed');
    expect(still!.attempts).toBeGreaterThanOrEqual(5);
    // Fixed in CompanyCam, Import again tries it once more.
    fake.brokenOriginals.clear();
    await runAll('import');
    expect(store.photos.has('companycam:photo:a1')).toBe(true);
  });

  it('reads tags per photo when CompanyCam ignores the tag filter', async () => {
    fake.honoursTagFilter = false;
    await connectFake();
    const run = await runAll('import');
    expect(run.status).toBe('done');
    expect((run.state as { tagMode?: string }).tagMode).toBe('per_photo');
    expect(store.photos.get('companycam:photo:a1').tags).toEqual(['Rough-in']);
    expect(store.photos.get('companycam:photo:n1').tags).toEqual([]);
  });

  it('a project picked on the review list is copied by the next import; a copied one cannot be moved', async () => {
    await connectFake();
    await runAll('import');
    const d = await decisions();
    const [ann] = await db.select().from(customers).where(eq(customers.displayName, 'Ann Twin'));
    await ben.post(`/api/admin/datamove/companycam/projects/${d['p-two']!.id}/resolve`).send({ action: 'customer', customerId: ann!.id });
    await runAll('import');
    expect(store.photos.get('companycam:photo:d1')).toMatchObject({ customerId: ann!.id, jobId: null });
    const moved = await ben.post(`/api/admin/datamove/companycam/projects/${d['p-two']!.id}/resolve`).send({ action: 'skip' });
    expect(moved.status).toBe(409);
  });
});

describe('CCM-045 verify', () => {
  it('compares CompanyCam’s photos per project with ProTech OS and copies any that are missing', async () => {
    await connectFake();
    await runAll('import');
    fake.data.photos.push({ id: 'late', project_id: 'p-addr', captured_at: T + 5000 });
    const run = await runAll('verify');
    expect(run.status).toBe('done');
    expect(run.counts).toMatchObject({ verifyMissing: 1, copied: 1, verifiedProjects: 2 });
    expect(store.photos.has('companycam:photo:late')).toBe(true);
    const [p] = await db.select().from(companycamProjects).where(eq(companycamProjects.ccId, 'p-addr'));
    expect(p).toMatchObject({ verifyState: 'done', verifiedCcCount: 3, verifiedLocalCount: 3 });
    // A photo that cannot be copied shows as a difference.
    fake.data.photos.push({ id: 'late2', project_id: 'p-addr', captured_at: T + 6000 });
    fake.brokenOriginals.set('late2', 500);
    await runAll('verify');
    const [q] = await db.select().from(companycamProjects).where(eq(companycamProjects.ccId, 'p-addr'));
    expect(q).toMatchObject({ verifiedCcCount: 4, verifiedLocalCount: 3 });
    expect((await ben.get('/api/admin/datamove/companycam')).body.projects.mismatched).toBe(1);
  });
});

describe('CCM-005, CCM-060, CCM-061 job, bots, build log', () => {
  it('the every-minute job continues a run; with none it only says so', async () => {
    await connectFake();
    expect((await runJob(db, 'companycam-move')).detail).toBe('No CompanyCam run is going.');
    await startRun(db, 'dry_run', { id: benId, name: 'Ben' });
    for (let i = 0; i < 20; i++) {
      const r = await runJob(db, 'companycam-move');
      if (r.detail === 'Dry run finished.') break;
    }
    const [run] = await db.select().from(companycamRuns);
    expect(run!.status).toBe('done');
    // The page and the job share one lease.
    await startRun(db, 'dry_run', { id: benId, name: 'Ben' });
    await db.execute(sql`insert into datamove.lease (name, holder, expires_at) values ('companycam-move', 'someone', now() + interval '1 minute')`);
    expect((await tickWithLease(db)).message).toMatch(/Another call/);
  });

  it('a preview build carries a started import forward and prints counts; it never starts one itself', async () => {
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);
    expect(await continueCompanyCamMove(db, { log })).toBe('skipped'); // no token
    await connectFake();
    expect(await continueCompanyCamMove(db, { log })).toBe('idle');
    expect(await db.select().from(companycamRuns)).toHaveLength(0);
    await startRun(db, 'import', { id: benId, name: 'Ben' });
    expect(await continueCompanyCamMove(db, { log, budgetMs: 120_000 })).toBe('done');
    expect(lines.at(-1)).toMatch(/^finished: run import done; projects \d+ .*photos copied [1-9]\d* /);
    expect(lines.join('\n')).not.toMatch(/Smith|Garcia|@/); // counts only
  });

  it('with Ben\'s go-ahead, a build picks up an import that was stopped; a finished one is left alone', async () => {
    const lines: string[] = [];
    const log = (m: string) => lines.push(m);
    await connectFake();
    await startRun(db, 'import', { id: benId, name: 'Ben' });
    await tick(db, { budgetMs: 1 });
    await stopRun(db, { name: 'Ben' });
    expect(await continueCompanyCamMove(db, { log })).toBe('idle'); // without the go-ahead, nothing starts
    expect(await continueCompanyCamMove(db, { log, resumeStoppedImport: true, budgetMs: 120_000 })).toBe('done');
    expect(lines.join('\n')).toMatch(/started the import again where it stopped/);
    const runs = await db.select().from(companycamRuns);
    expect(runs.filter((r) => r.mode === 'import').map((r) => r.status).sort()).toEqual(['done', 'stopped']);
    expect(await continueCompanyCamMove(db, { log, resumeStoppedImport: true })).toBe('idle'); // done stays done
  });

  it('reads a description sent as text, as an object, or not at all (real-account shapes)', async () => {
    expect(captionText('  Rack <b>before</b> ')).toBe('Rack before');
    expect(captionText({ content: 'Panel labeled' })).toBe('Panel labeled');
    expect(captionText({ text: { html: '<p>Wire run</p>' } })).toBe('Wire run');
    expect(captionText([{ body: 'a' }, 'b'])).toBe('a b');
    expect(captionText(null)).toBeNull();
    expect(captionText({ id: 7 })).toBeNull();
    // A photo whose description is an object copies, with that text as its caption.
    fake.data.photos[0]!.description = { content: 'Rack before (object)' } as never;
    await connectFake();
    const run = await runAll('import');
    expect(run.counts.failed ?? 0).toBe(0);
    expect(store.photos.get('companycam:photo:a1')?.caption).toBe('Rack before (object)');
  });

  it('companycam_move_status is for admins and shows counts, never names', async () => {
    await connectFake();
    await runAll('import');
    const token = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'GrokBot', tokenHash: sha256(token), tokenPrefix: token.slice(0, 12), userId: benId, scopes: ['crm:read'] });
    const res = await request(app).post('/api/agent/tools/companycam_move_status').set('Authorization', `Bearer ${token}`).send({});
    expect(res.status).toBe(200);
    const body = res.body.result ?? res.body;
    expect(body).toMatchObject({ connected: true, run: { mode: 'import', status: 'done' }, photos: { copied: 3 }, projects: { needsReview: 2 } });
    expect(JSON.stringify(body)).not.toMatch(/Hartley|Lakeview|Mystery|Mike|ProTech Audio/);
    const tech = await createUser({ email: 'tech@example.com', role: 'technician' });
    const other = `ptos_${crypto.randomUUID().replaceAll('-', '')}${crypto.randomUUID().replaceAll('-', '')}`;
    await db.insert(apiTokens).values({ name: 'Tech bot', tokenHash: sha256(other), tokenPrefix: other.slice(0, 12), userId: tech.id, scopes: ['crm:read'] });
    const refused = await request(app).post('/api/agent/tools/companycam_move_status').set('Authorization', `Bearer ${other}`).send({});
    expect(refused.status).toBe(403);
    expect((await request(app).get('/api/admin/datamove/companycam').set('Authorization', `Bearer ${token}`)).status).toBe(403);
  });

  it('the preview build prints counts only, and writes nothing', async () => {
    const lines: string[] = [];
    expect(await logCompanyCamCheck(db, { log: (m) => lines.push(m) })).toBe('skipped');
    await connectFake();
    expect(await logCompanyCamCheck(db, { log: (m) => lines.push(m) })).toBe('done');
    const text = lines.join('\n');
    expect(text).toMatch(/4 project\(s\) \(1 archived\), 2 user\(s\)/);
    expect(text).toMatch(/1 by address, 1 by name, 0 by contact \(1 with a job\); 1 with several possible customers, 1 with none/);
    expect(text).toMatch(/5 photo\(s\)/);
    expect(text).not.toMatch(/Hartley|Lakeview|Mystery|Duplex|Orchard|Mike/);
    expect(await db.select().from(companycamProjects)).toHaveLength(0);
    expect(fake.calls.every((c) => c.startsWith('GET '))).toBe(true);
  });
});

describe('CCM-021 the matcher', () => {
  it('several customers at an address are settled by the project name', async () => {
    fake.data.projects = [{ id: 'p-x', name: 'Bob Twin', address: { street_address_1: '9 Twin Oaks Dr', postal_code: '19380' } }];
    fake.data.photos = [];
    await connectFake();
    await runAll('dry_run');
    const [bob] = await db.select().from(customers).where(eq(customers.displayName, 'Bob Twin'));
    const [p] = await db.select().from(companycamProjects).where(and(eq(companycamProjects.ccId, 'p-x')));
    expect(p).toMatchObject({ decision: 'matched', method: 'address', customerId: bob!.id });
  });
});
