import { beforeEach, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import {
  auditLog,
  purchaseRequests,
  purchaseOrderLines,
  customers,
  engineeringSettings,
  engineeringTests,
  engineeringRuns,
} from '@shared/schema';
import { emptyDoc } from '@shared/layout/types';
import { layoutPlans } from '@shared/schema/layout';
import type { EngineeringReview } from '@shared/engineering';
import type { BenchTask } from '@shared/engineering-tests';
import { quoteLineSchema, type QuoteLine } from '@shared/proposals/schemas';
import { wireRuns } from '../../server/engineering/wire-routes';
import { planOrders, prepareOrders } from '../../server/purchasing/orders';
import { procurementCheck } from '../../server/purchasing/procurement';
import { recordManualPayment } from '../../server/money/payments';
import { designChecks } from '../../server/engineering/design-checks';
import { designGate } from '../../server/engineering/design-holds';
import { observationTick } from '../../server/engineering/observations';
import { environment } from '../../server/engineering/settings';
import { defaultQuoteContent } from '../../server/proposals/services/quotes';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const line = (id: string, name: string, only: Partial<QuoteLine> = {}) =>
  quoteLineSchema.parse({
    id,
    name,
    manufacturer: 'Fixture',
    model: id,
    sku: id,
    quantity: 1,
    location: 'Den',
    system: 'Video',
    priceCents: 12345,
    costCents: 9000,
    ...only,
  });
const tv = line('T90', 'TV', { description: 'VESA 300 x 400 mm. Weight 45 lb.' });
const bracket = line('M2', 'Wall mount', { description: 'VESA 200 x 200 mm. Max load 85 lb.' });
const door = line('DB3', 'Doorbell', { system: 'Access', location: 'Entry' });
const scope = 'Mount the screen in the Den. Wire the Entry doorbell.';
const proposal = (lines: QuoteLine[], text = scope) => ({
  ...defaultQuoteContent('House upgrade'),
  scope: text,
  lines,
});
const api = '/api/proposals/os/engineering/quotes/';
const reviewTool = 'proposals_design_review',
  measureTool = 'proposals_measure_route';

beforeEach(async () => {
  setProposalsContext(undefined);
  await resetDb();
});

async function fixture(lines: QuoteLine[], text = scope) {
  const owner = await createUser({ email: 'designer@example.test', role: 'admin' });
  const actor = await loggedIn(owner.email);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: owner.id });
  const [client] = await db.insert(customers).values({ displayName: 'Design sample' }).returning();
  const {
    body: { quoteId },
  } = await actor
    .post('/api/proposals/os/proposals')
    .send({ customerId: client.id, name: 'Media upgrade' })
    .expect(201);
  const path = '/api/proposals/workspace';
  const save = async (command: object) => {
    const { revision } = (await actor.get(path).expect(200)).body;
    return (await actor.post(path).send({ revision, command }).expect(200)).body;
  };
  await save({ type: 'quote.save', quoteId, patch: { lines, scope: text } });
  const read = async (session = actor) => (await session.get(api + quoteId).expect(200)).body as EngineeringReview;
  const check = async (notes = '') =>
    (
      await actor
        .post(api + quoteId)
        .send({ revision: (await read()).revision, answers: {}, notes, research: false })
        .expect(200)
    ).body as EngineeringReview;
  const publish = async (action: 'present' | 'capture', id = quoteId) => {
    const list = (await actor.get('/api/proposals/proposals?quoteId=' + id).expect(200)).body;
    return actor
      .post('/api/proposals/proposals')
      .send({ action, quoteId: id, expectedFingerprint: list.current.fingerprint });
  };
  const mint = async (scopes: string[], userId = owner.id) =>
    (await actor.post('/api/admin/tokens').send({ name: 'Synthetic review', scopes, userId }).expect(201)).body.token;
  const call = (token: string, name: string, data: object = { quoteId }) =>
    request(app)
      .post('/api/agent/tools/' + name)
      .set('Authorization', 'Bearer ' + token)
      .send(data);
  return { owner, actor, client, quoteId, save, read, check, publish, mint, call };
}

it('shows the same per-room Sonos Amp advice in the saved design and MCP without changing the quote', async () => {
  const lines = [
    line('SR-WMS-12U', '12U equipment rack', { system: 'Rack' }),
    line('Sonos-Amp', 'Sonos Amp', { system: 'Audio', quantity: 3 }),
    line('SR-SHELF-2U', 'Strong 2U rack shelf', { location: 'Office' }),
    line('optional', 'Strong 2U rack shelf', { optional: true, selected: false }),
    line('independent', 'Sonos Amp', { location: 'Living room' }),
  ];
  const { read, call, mint } = await fixture(lines, 'Install audio equipment.');
  const before = (await read()).design!;
  const questions = before.sizing.find(s => s.name === 'Rack Builder')!.questions.filter(q => q.includes('SR-SHELF-2U'));
  expect(questions).toEqual([expect.stringContaining('Den · Recommend 2 × Strong 2U')]);
  expect(before.systems.find(group => group.room === 'Den' && group.system === 'Rack')?.missing)
    .not.toContain('rack shelves or ears');
  const saved = (await call(await mint(['proposals:write']), reviewTool).expect(200)).body.result;
  expect(saved.sizing).toEqual(before.sizing);
  expect((await read()).design?.quoteRevision).toBe(before.quoteRevision);
});

it('does not suggest extra rack ears for a CORE 3 or an unassigned shelf for a supplied Amp kit', () => {
  const rack = line('SR-WMS-12U', '12U wall rack');
  const core = line('C4-CORE3', 'Control4 CORE 3');
  const multi = line('4S-AMPLTIUS1BLK', 'Sonos Amp Multi');
  const kit = line('4S-RKMTAWW1BLK', 'Sonos Amp Multi 2U Rack Mount');
  for (const equipment of [[rack, core], [rack, multi, kit]])
    expect(designChecks(proposal(equipment)).systems[0].missing).not.toContain('rack shelves or ears');
});

it('calculates a private reference fee only for a clearly scoped design area', () => {
  const fees = (text: string) => designChecks(proposal([], text)).fees;
  expect(fees('A 5,000 ft² whole home design.')).toEqual([
    expect.objectContaining({ scope: 'Whole home', area: 5000, referenceCents: 250000 }),
  ]);
  expect(fees('Plan a major renovation of 1,200 square feet.')[0]).toMatchObject({ referenceCents: 30000 });
  expect(fees('A 400 sq ft theater.')[0]).toMatchObject({ referenceCents: 10000, specialty: true });
  expect(fees('A 450 sq. ft. theater.')[0]).toMatchObject({ referenceCents: 11250 });
  expect(fees('This home is 5,000 sq. ft. Design a theater.')[0]).toMatchObject({ area: null });
  expect(fees('Plan a whole-home renovation of a 5,000 sq. ft. property.')).toEqual([
    expect.objectContaining({ scope: 'Major renovation', referenceCents: null }),
  ]);
  expect(fees('Design a simulator for 450 sq ft.')[0]).toMatchObject({ referenceCents: null, specialty: true });
  expect(fees('A 5,000 ft² house. Design a theater.')[0]).toMatchObject({ area: null });
  expect(fees('Add a theater inside a 5,000 ft² house.')[0]).toMatchObject({ area: null });
  expect(fees('A theater of 400 to 600 square feet.')[0]).toMatchObject({ area: null });
  expect(fees('Optional Wi-Fi assessment.')).toEqual([]);
  expect(fees('Whole-house Wi-Fi assessment for 5,000 sq ft.')).toEqual([]);
  const draft = proposal([door], 'Whole home design.');
  const original = structuredClone(draft);
  expect(designChecks(draft, undefined, 5000).fees[0].referenceCents).toBe(250000);
  expect(draft).toEqual(original);
});

it('keeps the source of each room’s intent and leaves ambiguous promises open', () => {
  const lines = [
    line('A', 'Speaker', { system: 'Audio', location: 'Office' }),
    line('B', 'Speaker', { system: 'Audio', location: 'Den' }),
  ];
  const quote = proposal(lines, 'Play music in the office audio zone. Add a residential audio connection.');
  const checks = designChecks(quote);
  expect(checks.systems[0]).toMatchObject({
    intent: 'Play music in the office audio zone.',
    intentSource: 'Scope of work',
  });
  expect(checks.systems[1]).toMatchObject({ intent: null, intentSource: null });
  expect(designChecks({ ...quote, summary: 'Use the TV audio in the den.' }).systems[1]).toMatchObject({
    intent: 'Use the TV audio in the den.',
    intentSource: 'Proposal summary',
  });
});

it('checks small rack, camera retention and access points independently and keeps optional parts out of labor and counts', () => {
  const lines = [
    line('SR-WMS-12U', '12U wall rack', { location: 'Closet' }),
    line('AN-220-SW-R-16-POE', 'Network switch', { location: 'Closet' }),
    line('UVC-G6-BULLET', 'Camera', { quantity: 4, laborHours: 0.5, location: 'Outside' }),
    line('AN-530-AP-I', 'Access point', { quantity: 2, location: 'Upstairs' }),
    line('add', 'Camera junction box', {
      location: 'Outside',
      optional: true,
      selected: false,
      quantity: 4,
      laborHours: 3,
    }),
    line('fit', 'System testing', { kind: 'labor', quantity: 1.5, location: 'Upstairs' }),
  ];
  const checks = designChecks(proposal(lines));
  expect(checks.hours).toBe(3.5);
  expect(checks.sizing.map((s) => s.name)).toEqual(['Rack Builder', 'Network Planner', 'Camera storage']);
  expect(checks.sizing[2].summary).toContain('4 × 4K');
  expect(checks.sizing[2].summary).toContain('62 days');
  expect(checks.systems.find((s) => s.room === 'Outside')).toMatchObject({
    quantity: 4,
    hours: 2,
    missing: expect.arrayContaining(['junction boxes', 'patch cords', 'connectors', 'consumables']),
  });
  expect(checks.systems.find((s) => s.room === 'Closet')!.missing).toContain('rack shelves or ears');
  expect(checks.systems.find((s) => s.room === 'Upstairs')!.missing).not.toContain(
    'installation labor or a shared allowance',
  );
  const partial = designChecks(proposal([...lines, line('jb', 'Junction box', { location: 'Outside' })]));
  expect(partial.systems.find((s) => s.room === 'Outside')!.missing).toContain(
    'junction boxes (1 listed for 4 devices)',
  );
});

it('blocks a known selected mismatch before a check, keeps capture private and shows a timeout or empty result as unresolved', async () => {
  const { actor, read, publish, check, quoteId } = await fixture([tv, bracket]);
  expect((await read()).design).toMatchObject({
    review: 'unreviewed',
    hold: 'incompatible',
    holdDetails: ['Den · VESA pattern · Display 300 × 400 · Mount 200 × 200'],
  });
  expect((await publish('capture')).status).toBe(201);
  expect((await publish('present')).status).toBe(409);
  await check();
  await db.execute(
    sql`update core.engineering_reviews set status='researching',next_check=now()-interval '5 minutes' where quote_id=${quoteId}`,
  );
  expect((await read()).design).toMatchObject({ review: 'failed', hold: 'incompatible' });
  await db.execute(
    sql`update core.engineering_reviews set status='completed',result='{"requirements":[],"findings":[],"warnings":[]}' where quote_id=${quoteId}`,
  );
  expect((await read()).design).toMatchObject({ review: 'incomplete', hold: 'incompatible' });
  expect(
    (await actor.get('/api/proposals/os/engineering/reviews').expect(200)).body.reviews[0].unresolved,
  ).toBeGreaterThan(0);
  expect((await publish('present')).status).toBe(409);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
});

it('keeps the fix and owner private and flags an earlier lesson when a matching bench result changes', async () => {
  const { actor, mint, call, read, quoteId, owner } = await fixture([door], 'Inspect the existing doorbell.');
  const revision = (await read()).design!.quoteRevision;
  const endpoint = '/api/engineering/tests';
  await actor
    .post(endpoint)
    .send({
      quoteId,
      quoteRevision: revision,
      critical: true,
      title: 'Backplate clearance',
      lineIds: [door.id],
      steps: [{ action: 'Try the bracket', expected: 'Cable clears the plate' }],
    })
    .expect(201);
  const result = async (outcome: 'passed' | 'failed') => {
    const [test] = await db.select().from(engineeringTests);
    await actor
      .post(endpoint + '/' + test.id)
      .send({
        revision: test.revision,
        input: {
          action: 'result',
          outcome,
          conditions: 'PRIVATE HOUSE',
          observations: [
            outcome === 'failed' ? 'Insufficient clearance behind the cable.' : 'Alternate trim clears the cable.',
          ],
        },
      })
      .expect(200);
  };
  await result('failed');
  await observationTick(db);
  const lessons = '/api/proposals/os/engineering/observations';
  const [row] = (await actor.get(lessons).expect(200)).body.observations;
  const edit = {
    id: row.id,
    revision: row.revision,
    issue: row.issue,
    parts: row.parts,
    status: 'confirmed',
    reference: 'bench-test',
    evidence: 'The supplied plate leaves insufficient room for the connection.',
    fix: 'PRIVATE alternate trim test.',
  };
  const standardUrl = 'https://www.notion.so/company/standard';
  await actor
    .post(lessons)
    .send({ ...edit, standardUrl })
    .expect(400);
  await actor
    .post(lessons)
    .send({ ...edit, standardUrl: 'https://notion.so.example.test/wrong', standardVerified: true })
    .expect(400);
  await actor.post(lessons).send(edit).expect(200);
  const confirmed = (await actor.get(lessons).expect(200)).body.observations[0];
  expect(confirmed).toMatchObject({
    status: 'confirmed',
    recheck: false,
    review: { ownerId: owner.id, fix: edit.fix },
  });
  expect(confirmed.review.standardUrl).toBeUndefined();
  const token = await mint(['proposals:write']);
  const warnings = async () => (await call(token, reviewTool).expect(200)).body.result.equipmentLessons;
  expect((await warnings())[0]).toContain('Documented check');
  expect(JSON.stringify(await warnings())).not.toMatch(/PRIVATE|designer|supplied plate/);
  await result('passed');
  await observationTick(db);
  expect((await warnings())[0]).toContain('Unconfirmed report');
  const stale = (await actor.get(lessons).expect(200)).body;
  expect(stale.observations[0]).toMatchObject({ recheck: true, review: { ownerId: owner.id, fix: edit.fix } });
  expect(stale.impacts).toHaveLength(0);
  await actor
    .post(lessons)
    .send({ ...edit, revision: confirmed.revision })
    .expect(400);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
});

it('requires a critical signal-path test before presentation even when no tracked review has been requested', async () => {
  const unit = line('EA-300-LYNK', 'Episode Lynk', { manufacturer: 'Episode', system: 'Audio' });
  const { read, check, publish, actor, quoteId } = await fixture(
    [unit],
    'Group the Control4 source in the Den and synchronize playback.',
  );
  expect((await read()).design).toMatchObject({ review: 'unreviewed', hold: 'test' });
  expect((await publish('present')).status).toBe(409);
  await check();
  const bench = '/api/engineering/tests';
  const tasks = (await actor.get(bench + '?quoteId=' + quoteId)).body.tasks as BenchTask[];
  expect(tasks.filter((t) => t.critical).length).toBeGreaterThan(1);
  for (const t of tasks.filter((t) => t.critical))
    await actor
      .post(bench + '/' + t.id)
      .send({
        revision: t.revision,
        input: {
          action: 'result',
          outcome: 'passed',
          conditions: 'Synthetic bench',
          observations: ['Verified exact configuration.'],
        },
      })
      .expect(200);
  expect((await read()).design).toMatchObject({ hold: null });
  expect((await publish('present')).status).toBe(201);
});

it('keeps a measured door conflict on a copied design and price-only edit until equipment changes', async () => {
  const lock = line('L1', 'Door lock', { description: 'Door thickness 35 mm.' });
  const { check, quoteId, save, publish } = await fixture([lock], 'Install a deadbolt in the Den.');
  const review = await check('Door thickness 55 mm.');
  expect(review.result.findings.find((f) => f.title === 'Door thickness')?.status).toBe('incompatible');
  expect(review.design?.hold).toBe('incompatible');
  await save({
    type: 'quote.save',
    quoteId,
    patch: { lines: [{ ...lock, priceCents: 12495 }], title: 'Revised price' },
  });
  expect((await publish('present')).status).toBe(409);
  const copy = (await save({ type: 'quote.duplicate', quoteId })).selectedId;
  expect((await designGate(db, copy)).reason).toBe('incompatible');
  await save({
    type: 'quote.save',
    quoteId: copy,
    patch: { lines: [{ ...lock, id: 'new-id' }, door], scope: 'Install the deadbolt. Add the entry doorbell.' },
  });
  expect((await designGate(db, copy)).reason).toBe('incompatible');
  await save({
    type: 'quote.save',
    quoteId: copy,
    patch: { lines: [{ ...lock, model: 'L2', description: 'Door thickness 55 mm.' }] },
  });
  expect((await designGate(db, copy)).reason).toBeNull();
  expect((await designGate(db, quoteId)).reason).toBe('incompatible');
});

it('records the configured owner’s reason and evidence for one current advisory warning without overriding a hold', async () => {
  const { actor, quoteId, read, check } = await fixture([tv, bracket, door]);
  const review = await check();
  const hard = review.result.findings.find((f) => f.status === 'incompatible')!;
  const eligible = review.result.findings.find((f) => f.status === 'needs_information' && !f.critical)!;
  const body = (r: EngineeringReview, id: string) => ({
    revision: r.revision,
    token: r.corrections!.token,
    action: 'accept-risk',
    id,
    confirmed: true,
    reason: 'Spare fittings are available at the site.',
    evidence: 'Installer confirmed fit with the supplied plate.',
  });
  const endpoint = api + quoteId + '/corrections';
  await actor.post(endpoint).send(body(review, hard.id)).expect(409);
  const other = await loggedIn((await createUser({ email: 'another-admin@example.test', role: 'admin' })).email);
  await other
    .post(endpoint)
    .send(body(await read(other), eligible.id))
    .expect(403);
  await actor
    .post(endpoint)
    .send({ ...body(review, eligible.id), reason: undefined })
    .expect(400);
  await actor.post(endpoint).send(body(review, eligible.id)).expect(200);
  await actor.post(endpoint).send(body(review, eligible.id)).expect(409);
  const updated = await read();
  expect(updated.corrections!.history[0]).toMatchObject({
    action: 'accept-risk',
    actor: 'designer',
    risk: { current: true, findingId: eligible.id, reason: body(review, eligible.id).reason },
  });
  expect(updated.design?.hold).toBe('incompatible');
  for (const id of eligible.lineIds) expect(updated.corrections!.history[0].summary).toContain('1 × Fixture ' + id);
  expect(updated.result.findings.find((f) => f.id === eligible.id)?.status).toBe('needs_information');
  const changed = await check('The entry route changed.');
  expect(changed.corrections!.history[0].risk?.current).toBe(false);
});

it('mirrors route measurement privately, deduplicates concurrent requests and requires a measured length to release', async () => {
  const { mint, call, quoteId, actor, read } = await fixture([door], 'Inspect the existing doorbell.');
  const writer = await mint(['proposals:write']),
    reader = await mint(['proposals:read']);
  const list = async (token: string) =>
    (
      await request(app)
        .get('/api/agent/tools')
        .set('Authorization', 'Bearer ' + token)
        .expect(200)
    ).body.map((t: { name: string }) => t.name);
  expect(await list(writer)).toEqual(expect.arrayContaining([reviewTool, measureTool]));
  expect(await list(reader)).not.toContain(reviewTool);
  await call(reader, reviewTool).expect(403);
  await call(reader, measureTool).expect(403);
  await call(writer, reviewTool, { quoteId, online: true }).expect(400);
  const design = (await call(writer, reviewTool).expect(200)).body.result;
  expect(design).toMatchObject({ review: 'unreviewed', hold: null, layouts: null, racks: null });
  expect(JSON.stringify(design)).not.toMatch(/costCents|priceCents|password|transcript|manufacturerNotes/);
  const data = { quoteId, lineId: door.id, quoteRevision: design.quoteRevision };
  await call(writer, measureTool, { ...data, quoteRevision: 0 }).expect(409);
  await call(writer, measureTool, { ...data, critical: false }).expect(400);
  const responses = await Promise.all([
    call(writer, measureTool, data).expect(200),
    call(writer, measureTool, data).expect(200),
  ]);
  expect(responses.map((r) => r.body.result.created).sort()).toEqual([false, true]);
  const [task] = await db.select().from(engineeringTests);
  expect(task.critical).toBe(true);
  expect((await read()).design).toMatchObject({
    hold: 'test',
    systems: [{ routes: [{ task: { id: task.id, status: 'open' } }] }],
    pendingTests: [{ id: task.id, lineIds: [door.id], assignedTo: 'designer' }],
  });
  const save = (route: string) =>
    actor.post('/api/engineering/tests/' + task.id).send({
      revision: task.revision,
      input: {
        action: 'result',
        outcome: 'passed',
        conditions: 'Open wall',
        observations: [route, 'Cat6, test and label both ends.'],
      },
    });
  await save('Estimate 65 ft, closet to front door.').expect(400);
  await save('Closet to entry, unmeasured').expect(400);
  await save('Entry, measured 65 ft').expect(400);
  await save('Closet to entry, -12 ft').expect(400);
  await save('Closet to entry, 0 ft').expect(400);
  await save('Closet to entry, measured 65 ft.').expect(200);
  expect((await call(writer, reviewTool)).body.result).toMatchObject({
    hold: null,
    pendingTests: [],
    systems: [{ routes: [{ task: { status: 'measured' } }] }],
  });
  expect(await db.select().from(engineeringTests)).toHaveLength(1);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
});

it('shows only authorized matched plan revisions and withholds drawings and area for other sites or missing CRM access', async () => {
  const { mint, call, quoteId, actor, client, read } = await fixture([door], 'Whole home design. Review the plans.');
  const {
    body: { coreProjectId },
  } = await actor
    .post('/api/proposals/os/quotes/' + quoteId + '/job')
    .send({})
    .expect(200);
  const {
    rows: [other],
  } = await db.execute<{ id: string }>(
    sql`insert into core.projects(name,customer_id) values ('Another property',${client.id}) returning id`,
  );
  const [plan, otherPlan, alternate] = await db
    .insert(layoutPlans)
    .values([
      { name: 'First floor', coreProjectId, version: 7, doc: { ...emptyDoc(), homeSqft: 5000 } },
      { name: 'Other site', coreProjectId: other.id, version: 11, doc: { ...emptyDoc(), homeSqft: 9000 } },
      { name: 'Option', coreProjectId, status: 'draft', doc: { ...emptyDoc(), homeSqft: 12000 } },
    ])
    .returning();
  const design = (await read()).design!;
  expect(design.layouts).toEqual([
    expect.objectContaining({ label: 'First floor · v7', url: '/layout/plans/' + plan.id }),
  ]);
  expect(design.layouts![0].questions).toContain('Mock up equipment locations before presenting.');
  expect(design.fees[0].referenceCents).toBe(250000);
  await actor.get(api + quoteId + '/layout/' + otherPlan.id + '?version=11').expect(404);
  await actor.get(api + quoteId + '/layout/' + alternate.id + '?version=1').expect(404);
  await actor.get(api + quoteId + '/layout/' + plan.id + '?version=5').expect(404);
  const previewDoc = emptyDoc();
  previewDoc.devices.push({ id: 'marker', floorId: 'f1', type: 'tv', x: 5, y: 6, size: 1, rot: 45,
    stretchX: 2, stretchY: 3, note: 'Private installer note', photoIds: [crypto.randomUUID()] });
  await db.update(layoutPlans).set({ doc: previewDoc }).where(eq(layoutPlans.id, plan.id));
  const preview = await actor.get(api + quoteId + '/layout/' + plan.id + '?version=7').expect(200);
  expect(preview.body.doc.devices[0]).toMatchObject({ stretchX: 2, stretchY: 3, rot: 45 });
  expect(preview.text).not.toMatch(/photoIds|Private installer note/);
  await db.update(layoutPlans).set({ doc: plan.doc }).where(eq(layoutPlans.id, plan.id));
  const restricted = await mint(['proposals:write', 'layout:read']);
  const allowed = await mint(['proposals:write', 'crm:read', 'layout:read']);
  const blocked = (await call(restricted, reviewTool)).body.result;
  expect(blocked.layouts).toBeNull();
  expect(blocked.fees[0].area).toBeNull();
  expect((await call(allowed, reviewTool)).body.result.layouts).toEqual(design.layouts);
});

it('reviews only applied changes, closes stale edits and keeps the sold proposal intact', async () => {
  const { actor, quoteId, read, publish, check, save, mint, call } = await fixture(
    [tv],
    'Provide a theater display in the Den.',
  );
  const {
    body: { publication },
    status,
  } = await publish('present');
  expect(status).toBe(201);
  await actor
    .post('/api/proposals/proposals/' + publication.id + '/accept')
    .send({
      expectedFingerprint: publication.fingerprint,
      acknowledgeOffline: true,
      approverName: 'Sample owner',
      note: 'Approved offline',
    })
    .expect(200);
  const {
    rows: [sold],
  } = await db.execute<{ id: string; content: string }>(sql`
    select p.id,q.content from proposals.projects p join proposals.quotes q on q.id=p.quote_id where q.id=${quoteId}`);
  const first = await check();
  expect(first.design).toMatchObject({ stage: 'accepted', fees: [], editable: false });
  const { selectedId: changeOrderId } = await save({
    type: 'changeOrder.create',
    projectId: sold.id,
    title: 'Add another display',
  });
  await save({ type: 'changeOrder.save', changeOrderId, patch: { lines: [{ ...tv, quantity: 2 }] } });
  expect((await read()).design?.systems[0].quantity).toBe(1);
  for (const to of ['presented', 'accepted']) await save({ type: 'changeOrder.transition', changeOrderId, to });
  expect((await read()).design?.systems[0].quantity).toBe(1);
  await save({ type: 'changeOrder.apply', changeOrderId });
  const changed = await read();
  expect(changed.design).toMatchObject({ acceptedChange: 1, stage: 'accepted', review: 'stale' });
  expect(changed.context.lines[0].quantity).toBe(2);
  expect(changed.design?.systems[0].quantity).toBe(2);
  expect(changed.automatic).toBe(false);
  await actor
    .post(api + quoteId)
    .send({ revision: first.revision, notes: 'Old choice', answers: {}, research: false })
    .expect(409);
  const token = await mint(['proposals:write']);
  expect((await call(token, reviewTool).expect(200)).body.result).toMatchObject({
    acceptedChange: 1,
    systems: [{ quantity: 2 }],
  });
  expect((await check()).design).toMatchObject({ stage: 'accepted', review: 'local' });
  expect(
    (await db.execute<{ content: string }>(sql`select content from proposals.quotes where id=${quoteId}`)).rows[0]
      .content,
  ).toBe(sold.content);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
  await db.execute(sql`update proposals.job_handoffs set core_project_id=null where quote_id=${quoteId}`);
  await actor.get(api + quoteId).expect(409);
  await call(token, reviewTool).expect(409);
});

const accessDoor = line('access', 'Door access reader', { system: 'Access', location: 'Entry' });
const cable = line('cat6', 'Cat6 wire', { system: 'Access', location: 'Entry' });
const measured = {
  action: 'result',
  outcome: 'passed',
  conditions: 'Measured on site',
  observations: ['Closet to entry reader, 65 ft', 'Cat6, label both ends and test.'],
};

it('distinguishes a real door run from advisory routes, reused wiring, packaging and alternate options', () => {
  const runs = (lines: QuoteLine[], text = '') => wireRuns(proposal(lines, text));
  expect(runs([tv, door, line('r', 'Router'), line('p', 'Cat6 patch cord'), line('a', 'Speaker')])).toEqual(
    [],
  );
  expect(runs([accessDoor], 'Reuse existing wiring at the Entry.')).toEqual([]);
  expect(runs([{ ...accessDoor, optional: true, selected: false }])).toEqual([]);
  expect(runs([door, { ...tv, location: door.location }], 'Wire the Entry doorbell.')).toMatchObject([
    { endpoint: { id: door.id } },
  ]);
  expect(
    runs([tv, door, { ...cable, location: 'Closet' }], 'Run 65 ft of Cat6 from Closet to front door.'),
  ).toMatchObject([
    { endpoint: { id: door.id }, cableIds: [cable.id], room: 'Entry', fixed: true },
  ]);
  expect(runs([tv, door], 'Run wire from the closet to the Den door.')).toEqual([]);
  expect(runs([door, { ...door, id: 'garage', location: 'Garage' }], 'Run cable from closet to door.')).toEqual([]);
  expect(runs([{ ...accessDoor, name: 'Reader' }])).toHaveLength(1);
  expect(runs([line('w', 'Wireless doorbell')], 'Wire the doorbell.')).toEqual([]);
  expect(runs([line('box', '1000 ft spool of Cat6 cable')])).toEqual([]);
  expect(runs([accessDoor, cable, tv], 'Run wire from the closet to the Entry.')).toMatchObject([
    { endpoint: { id: accessDoor.id }, cableIds: [cable.id], room: 'Entry', fixed: false },
  ]);
  expect(
    runs([accessDoor, { ...cable, location: 'Closet' }], 'Run Cat6 from the Closet to Entry.'),
  ).toMatchObject([{ endpoint: { id: accessDoor.id }, cableIds: [cable.id], room: 'Entry' }]);
  expect(runs([accessDoor, { ...cable, name: 'Cat6, 65 ft' }])[0].fixed).toBe(true);
  expect(runs([accessDoor, { ...cable, name: 'Cat6, 65 ft allowance' }])[0].fixed).toBe(false);
});

it('automatically assigns an authorized cable edit once, leaves reads inert, preserves the assignee and reopens a changed run', async () => {
  const { actor, owner, quoteId, mint, call, read, check, save, publish } = await fixture(
    [door],
    'Inspect the existing doorbell.',
  );
  const writer = await mint(['proposals:write']);
  const reader = await mint(['proposals:read']);
  const tech = await createUser({ role: 'technician', email: 'measure@example.test' });
  const installer = await loggedIn(tech.email);
  const current = async () => (await db.select().from(engineeringTests))[0];
  const edit = {
    quoteId,
    requestId: 'assign-entry-measurement',
    revision: (await read()).design!.quoteRevision,
    scope: 'Run 65 ft of Cat6 from the closet to the Entry doorbell.',
  };
  await call(reader, 'proposals_edit_proposal', edit).expect(403);
  await call(writer, reviewTool).expect(200);
  expect(await current()).toBeUndefined();
  await call(writer, 'proposals_edit_proposal', edit).expect(200);
  await call(writer, 'proposals_edit_proposal', edit).expect(200);
  const first = await current();
  expect(first).toMatchObject({
    assignee: owner.id,
    critical: true,
    outcome: null,
    equipment: [{ id: door.id }],
  });
  const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'engineering.route.create'));
  expect(audit).toMatchObject([{ actorUserId: owner.id, actorKind: 'bot', entityId: first.id }]);
  const view = (await call(writer, reviewTool).expect(200)).body.result;
  expect(view).toMatchObject({
    hold: 'test',
    systems: [{ routes: [{ task: { id: first.id, assignedTo: 'designer', critical: true } }] }],
  });
  expect(view.holdDetails.join(' ')).toContain('fixed length');
  expect((await publish('present')).status).toBe(409);
  const request = { quoteId, quoteRevision: view.quoteRevision, lineId: door.id };
  await Promise.all(
    [1, 2].map(async () => {
      expect((await call(writer, measureTool, request).expect(200)).body.result).toEqual({
        id: first.id,
        created: false,
      });
    }),
  );
  const path = '/api/engineering/tests/' + first.id;
  await installer.post(path).send({ revision: first.revision, input: measured }).expect(403);
  await actor
    .post(path)
    .send({ revision: first.revision, input: { action: 'assign', assignee: tech.id } })
    .expect(200);
  await check();
  const { revision } = await current();
  await installer
    .post(path)
    .send({
      revision,
      input: { ...measured, observations: ['Closet to door, plan 65 ft', measured.observations[1]] },
    })
    .expect(400);
  await installer.post(path).send({ revision, input: measured }).expect(200);
  expect((await read()).design?.hold).toBeNull();
  await save({ type: 'quote.save', quoteId, patch: { lines: [{ ...door, priceCents: 20000 }] } });
  expect(await current()).toMatchObject({ id: first.id, assignee: tech.id, outcome: 'passed' });
  await save({ type: 'quote.save', quoteId, patch: { lines: [{ ...door, quantity: 2 }] } });
  const reopened = await current();
  expect(reopened).toMatchObject({ id: first.id, assignee: tech.id, outcome: null });
  expect(reopened.history.some((e) => e.action === 'passed')).toBe(true);
  expect((await read()).design?.hold).toBe('test');
  await installer.post(path).send({ revision: reopened.revision, input: measured }).expect(400);
  await installer
    .post(path)
    .send({
      revision: reopened.revision,
      input: {
        ...measured,
        observations: ['Closet to left door, 65 ft\nCloset to right door, 73 ft', measured.observations[1]],
      },
    })
    .expect(200);
  expect((await read()).design?.hold).toBeNull();
  expect(await db.select().from(engineeringTests)).toHaveLength(1);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
});

it('keeps the estimated run presentable and assigned at kickoff, holds only its wire and rechecks evidence before release', async () => {
  const { actor, owner, quoteId, read, check, publish, mint, call } = await fixture(
    [accessDoor, cable, tv],
    'Run cable from closet to Entry reader. Cat6 allowance estimated at 80 ft for Entry.',
  );
  const current = async () => (await db.select().from(engineeringTests))[0];
  const task = await current();
  expect(task).toMatchObject({
    assignee: owner.id,
    critical: false,
    equipment: [{ id: accessDoor.id }, { id: cable.id }],
  });
  expect(task.activeAt).not.toBeNull();
  await check();
  expect((await read()).design).toMatchObject({
    hold: null,
    pendingTests: [{ id: task.id, assignedTo: 'designer' }],
  });
  const result = await publish('present');
  expect(result.status).toBe(201);
  const { publication } = result.body;
  await actor
    .post('/api/proposals/proposals/' + publication.id + '/accept')
    .send({
      expectedFingerprint: publication.fingerprint,
      acknowledgeOffline: true,
      approverName: 'Sample owner',
      note: 'Approved offline',
    })
    .expect(200);
  const [{ projectId, jobId, milestone, amount }] = (
    await db.execute<{ projectId: string; jobId: string; milestone: string; amount: number }>(sql`
    select h.materials_project_id "projectId", h.core_project_id "jobId", m.id milestone,m.amount_cents amount
      from proposals.job_handoffs h join core.invoice_milestones m on m.job_id=h.core_project_id
      where h.quote_id=${quoteId} and m.trigger='acceptance' and m.archived_at is null`)
  ).rows;
  const restricted = (
    await call(await mint(['crm:write', 'projects:write']), 'job_kickoff_get', { jobId }).expect(200)
  ).body.result;
  expect(restricted.engineering.bench).toEqual([]);
  const kickoff = (await actor.get('/api/lifecycle/jobs/' + jobId + '/pm-package').expect(200)).body;
  expect(kickoff.engineering.bench).toMatchObject([
    { owner: 'designer', pending: true, status: 'Measure before wire purchase' },
  ]);
  expect(JSON.stringify(kickoff.rooms)).toContain('Measure the actual route');
  await recordManualPayment(db, {
    method: 'check',
    milestoneId: milestone,
    amountCents: Number(amount),
    userId: owner.id,
  });
  const linked = (
    await db.execute<{ line: string; item: string }>(sql`
    select line_id line,item_id item from core.engineering_material_links where quote_id=${quoteId}`)
  ).rows;
  const orderInput = async (part: QuoteLine) => {
    const [request] = await db
      .insert(purchaseRequests)
      .values({
        projectId,
        coreProjectId: jobId,
        projectItemId: linked.find((i) => i.line === part.id)!.item,
        source: 'shortage',
        itemName: part.name,
        partNumber: part.sku,
        brand: part.manufacturer,
        quantity: 1,
        unitCostCents: part.costCents,
        vendor: 'Fixture Supply',
      })
      .returning();
    return { requestIds: [request.id] };
  };
  const wire = await orderInput(cable);
  await expect(planOrders(db, wire)).rejects.toThrow(/actual cable route/);
  await expect(planOrders(db, await orderInput(tv))).resolves.toHaveProperty('groups.size', 1);
  const evidence = async (outcome: string) =>
    actor
      .post('/api/engineering/tests/' + task.id)
      .send({ revision: (await current()).revision, input: { ...measured, outcome } })
      .expect(200);
  await evidence('passed');
  const [order] = await prepareOrders(db, wire, { kind: 'person', userId: owner.id, name: owner.name });
  const lines = await db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.orderId, order.id));
  const before = await procurementCheck(db, order, lines);
  expect(before.holds.join(' ')).not.toMatch(/actual cable route/);
  await evidence('partial');
  const after = await procurementCheck(db, order, lines);
  expect(after.holds.join(' ')).toMatch(/actual cable route/);
  await evidence('passed');
  const repeated = await procurementCheck(db, order, lines);
  expect(repeated.holds.join(' ')).not.toMatch(/actual cable route/);
  expect(repeated.basis).not.toBe(before.basis);
  expect(await db.select().from(engineeringTests)).toHaveLength(1);
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
});

it('upgrades an existing manual route in place and keeps its explicit presentation requirement', async () => {
  const { quoteId, read, save, mint, call } = await fixture([door], 'Inspect the existing doorbell.');
  const writer = await mint(['proposals:write']);
  const { id } = (
    await call(writer, measureTool, {
      quoteId,
      lineId: door.id,
      quoteRevision: (await read()).design!.quoteRevision,
    }).expect(200)
  ).body.result;
  await save({
    type: 'quote.save',
    quoteId,
    patch: {
      lines: [cable, door],
      scope: 'Run a new Cat6 cable to the Entry doorbell, allowance only.',
    },
  });
  const view = (await read()).design!;
  expect(view.pendingTests).toMatchObject([{ id, lineIds: [door.id, cable.id] }]);
  expect(view.hold).toBe('test');
  expect(await db.select().from(engineeringTests)).toMatchObject([{ id, critical: true }]);
});

it('holds an older fixed run without writing on read, assigns it on local check and withdraws an untouched removed option', async () => {
  const { quoteId, read, check, save, mint, call, owner } = await fixture(
    [door],
    'Inspect the existing doorbell.',
  );
  await db.execute(sql`update proposals.quotes set content=jsonb_set(content::jsonb,'{scope}',
    '"Run 55 ft of Cat6 to the Entry doorbell."'::jsonb)::text where id=${quoteId}`);
  expect((await read()).design?.hold).toBe('test');
  const writer = await mint(['proposals:write']);
  expect((await call(writer, reviewTool).expect(200)).body.result.pendingTests).toEqual([]);
  expect(await db.select().from(engineeringTests)).toHaveLength(0);
  await check();
  await check();
  expect(await db.select().from(engineeringTests)).toMatchObject([{ assignee: owner.id, critical: true }]);
  await save({
    type: 'quote.save',
    quoteId,
    patch: { lines: [{ ...door, optional: true, selected: false }], scope: 'Inspect the existing doorbell.' },
  });
  expect(await db.select().from(engineeringTests)).toHaveLength(0);
  expect((await read()).design?.hold).toBeNull();
});
