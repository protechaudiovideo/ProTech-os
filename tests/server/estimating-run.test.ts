import { ESTIMATE_VERSION } from '../../server/proposals/consultations/estimate-store';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { app, db, createUser, loggedIn, resetDb } from './helpers';
import { customers, calendarBookings } from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import {
  recordingTime,
  matchVisit,
  consultationVisit,
  corroborates,
} from '../../server/proposals/consultations/estimate-match';
import { pasteKey, checkSalesKey } from '../../server/proposals/consultations/settings';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { processConsultation } from '../../server/proposals/consultations/process';

const at = new Date();
const visit = {
  eventType: 'consultation',
  title: 'Consultation (Audio) - Taylor Smith',
  description: 'Taylor Smith (215) 555-0104',
  location: '23 Example Way, Media, PA 19063',
  startsAt: new Date(+at - 300000),
  endsAt: new Date(+at + 300000),
};
const spoken = 'Install two speakers in the Den.';
const transcript = 'Hello Taylor. ' + spoken;
const fake = () =>
  vi.fn(async (_url: string, _options?: RequestInit) =>
    Response.json({
      status: 'completed',
      usage: { input_tokens: 500, output_tokens: 100 },
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                title: 'Sound system',
                summary: 'Speakers in the Den',
                scope: 'Install speakers in the Den.',
                items: [
                  {
                    productId: 'spk',
                    room: 'Den',
                    quantity: 2,
                    system: 'Audio',
                    citations: [spoken],
                    basis: 'requested',
                    reason: '',
                  },
                ],
                questions: [],
                assumptions: [],
              }),
            },
          ],
        },
      ],
    }),
  );

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
  await os();
  await pasteKey(db, 'openai', 'sk-testing-not-a-provider-key', null);
  await checkSalesKey(db, async () => ({ passed: true }));
  await db.insert(calendarBookings).values(visit);
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
   values('spk','protech','Test speaker','Test','SPK1','spk1','verified','test speaker',5000,0.5,'2024','2024')`);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
  setProposalsContext(undefined);
});
it('preserves an explicit notes-only visit without spending, creating a client or filing an estimate', async () => {
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  const data = normalizePlaudPayload({
    id: 'notes',
    title: '[Sales] Visit',
    summary: 'The owner requested notes only for this visit.',
    transcript: transcript + ' Notes only. No proposal.',
  });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  const result = await processConsultation(db, consultation.id);
  expect(result?.status).toBe('needs_person');
  expect(result?.reason).toContain('notes or design only');
  expect(fetch).not.toHaveBeenCalled();
  expect((await db.execute(sql`select * from proposals.estimate_runs`)).rows).toHaveLength(0);
  expect((await db.execute(sql`select * from proposals.quotes`)).rows).toHaveLength(0);
});

it('matches a new untagged sales visit, files one priced internal proposal and reuses the client', async () => {
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  const data = normalizePlaudPayload({ id: 'recording', title: 'Afternoon', transcript, summary:'The visit covered Den speakers.' });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  expect(consultation.status).toBe('received');
  const result = await processConsultation(db, consultation.id);
  expect(result?.status, result?.reason ?? undefined).toBe('draft_ready');
  expect((await fileRecording(db, data, 'plaud')).created).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [rec] = await db.select().from(consultations);
  const match = await matchVisit(db, await consultationVisit(db, at), null, true);
  expect(match.customerId).toBe(rec.customerId);
  expect(await db.select().from(customers)).toHaveLength(1);
  const rows = (await db.execute(sql`select status,content from proposals.quotes`)).rows;
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('open');
  const quote = JSON.parse(String(rows[0].content));
  expect(quote).toMatchObject({ taxBps: 600, laborTaxBps: 0, crew: 'with_alman', laborRateCents: 29_500 });
  expect(quote.lines.filter((l: { ruleKey: string }) => l.ruleKey)).toHaveLength(2);
  const tracked = await db.execute(
    sql`select lines from proposals.estimating_baselines where quote_id=${rec!.quoteId}`,
  );
  expect(tracked.rows).toMatchObject([{ lines: [{ sku: 'SPK1', quantity: 2 }] }]);
  expect(JSON.stringify(tracked.rows)).not.toContain('priceCents');
});
it('isolates Studio from customer, quote, opportunity and billing replay, and denies injected plans', async () => {
  await db.execute(
    sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at) values('c1','protech','CONTAMINATION',1,'2024','2024')`,
  );
  await db.execute(
    sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at) values('o1','protech','c1','CONTAMINATION','new',1,'2024','2024')`,
  );
  await db.execute(sql`insert into proposals.transcripts(id,tenant_id,opportunity_id,title,source_kind,source_name,source_key,content_hash,transcript,segments,status,created_at,updated_at)
   values('tr1','protech','o1','CONTAMINATION','plaud-mcp',${at.toISOString()},'k','hash',${transcript},'[]','imported','2024','2024')`);
  const path = '/api/proposals/os/consultations/estimates/studio/tr1';
  await createUser({ email: 'tech@example.com', role: 'technician' });
  await (await loggedIn('tech@example.com')).get(path).expect(403);
  await createUser({ email: 'admin@example.com', role: 'admin' });
  const user = await loggedIn('admin@example.com');
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  await user
    .post(path)
    .send({ requestId: randomUUID(), items: ['not allowed'] })
    .expect(400);
  const oldReport = {
    version: 2,
    title: 'DONT_SEND_OLD',
    history: { matches: [] },
    totalCents: 2400,
    hours: 0.1,
    equipmentCents: 1200,
    laborCents: 1000,
    feesCents: 100,
    taxCents: 100,
    engineering: { costCents: 4 },
    items: [{ name: 'Private older design', sku: 'SECRET_SKU', quantity: 1 }],
  };
  await db.execute(sql`insert into proposals.estimate_runs(kind,source_id,tenant_id,request_id,status,report,cost_micros)
  values('studio','tr1','protech',${randomUUID()},'completed',${JSON.stringify(oldReport)}::jsonb,20000)`);
  expect((await user.get(path)).body.run.upgradeAvailable).toBe(true);
  const initial = await user.post(path).send({ requestId: randomUUID() }).expect(200);
  expect(initial.body.run).toMatchObject({
    status: 'completed',
    report: { customer: 'Taylor Smith', hours: 1, taxPercent: 6, equipmentCents: 10000, laborCents: 29_500 },
  });
  expect(initial.body.run.upgradeAvailable).toBe(false);
  expect(initial.body.run.report.calculators.Network).toHaveLength(16);
  const check = await user.get(path+'/recheck').expect(200);
  expect(check.body.runId).toBe(initial.body.run.id);
  expect(check.body.issues).toBeInstanceOf(Array);
  expect(fetch).toHaveBeenCalledOnce();
  expect(initial.body.run.report.previous).toMatchObject({ hours: 0.1, totalCents: 2400, count: 1, costCents: 6 });
  expect(initial.body.run.report.previous.differences.join(' ')).toContain('SECRET_SKU');
  expect(fetch.mock.calls[0][1]?.body).not.toMatch(/SECRET_SKU|DONT_SEND_OLD/);
  expect(
    (
      await db.execute(sql`select report from proposals.estimate_runs where source_id='tr1' order by started_at`)
    ).rows.map((x) => x.report)[0],
  ).toEqual(oldReport);
  const again = await user.post(path).send({ requestId: randomUUID() }).expect(200);
  expect(again.body.run.id).toBe(initial.body.run.id);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1]?.body).not.toContain('CONTAMINATION');
  expect(await db.select().from(customers)).toHaveLength(0);
  expect((await db.execute(sql`select id from proposals.quotes`)).rows).toHaveLength(0);
});
it('refuses ambiguous visits and conflicting identities and converts recorder-local timestamps', async () => {
  expect(recordingTime('PLAUD · Feb 3, 2025 · 3:15 PM ET')?.toISOString()).toBe('2025-02-03T20:15:00.000Z');
  const one = await consultationVisit(db, at);
  expect(corroborates(one!, 'This is unrelated.')).toBe(false);
  await db.insert(customers).values({ displayName: 'Someone Else', phone: '2155550104' });
  expect((await matchVisit(db, one, null, true)).conflict).toBe(true);
  await db.insert(calendarBookings).values({ ...visit, title: 'Consultation - Different Person' });
  expect(await consultationVisit(db, at)).toBeNull();
});

it('searches beyond the shortlist and credits item labor on a corrected native draft', async () => {
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
 values('touch','protech','Zephyr T42 Touch Controller','Zephyr','T42','t42','verified','unrelated',29000,0.25,'2024','2024'),
 ('retired','protech','Zephyr T42 Touch Controller','Zephyr','T42R','t42r','needs_price','unrelated',29000,0.25,'2024','2024')`);
  const citation = 'Add a Zephyr T42 touch controller.';
  const payloads: string[] = [];
  const fetch = vi.fn(async (_url: string, req?: RequestInit) => {
    payloads.push(String(req?.body));
    const raw = await (await fake()('')).json();
    const message = raw.output[0].content[0];
    const out = JSON.parse(message.text);
    if (payloads.length === 1) {
      out.searches = ['Zephyr T42 touch controller'];
      out.questions = ['Source the requested controller.'];
    } else {
      out.items = [{ ...out.items[0], productId: 'touch', quantity: 1, citations: [citation] }];
      out.searches = [];
    }
    message.text = JSON.stringify(out);
    return Response.json(raw);
  });
  vi.stubGlobal('fetch', fetch);
  const data = normalizePlaudPayload({ id: 'recording', title: 'Afternoon', summary:'Speaker and controller discussion.', transcript: transcript + ' ' + citation });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  expect((await processConsultation(db, consultation.id))?.status).toBe('draft_ready');
  const [row] = (await db.execute(sql`select report, input_tokens from proposals.estimate_runs where kind='native'`))
    .rows;
  expect(payloads).toHaveLength(2);
  for (const payload of payloads) expect(JSON.parse(payload).instructions).toContain('ProTech design standards');
  const input = (i: number) => JSON.parse(JSON.parse(payloads[i]).input);
  expect(input(0).products.map((p: { id: string }) => p.id)).not.toContain('touch');
  expect(input(1).products.map((p: { id: string }) => p.id)).toEqual(['touch']);
  expect(payloads[1]).not.toMatch(/priceCents|costCents|29000|Taylor Smith/);
  expect(row.input_tokens).toBe(1000);
  expect(row.report).toMatchObject({
    version: ESTIMATE_VERSION,
    hours: 1.25,
    equipmentCents: 39000,
    revisions: [{ round: 1, searches: expect.any(Number), added: [expect.stringContaining('T42')] }],
  });
  const [q] = (await db.execute(sql`select content from proposals.quotes`)).rows;
  expect(
    JSON.parse(String(q.content))
      .lines.filter((l: { sku: string }) => l.sku)
      .map((l: { sku: string }) => l.sku),
  ).toEqual(['SPK1', 'T42']);
});

it('keeps the original equipment, prices provisional pulls and reports incomplete scope when correction fails', async () => {
  const rec =
    'Install two wireless access points in the Loft. Pull new network cable through finished walls. Include a router.';
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
 values ('ap','protech','Wireless Access Point','Test','AP8','ap8','verified','wireless access point',25000,0.5,'2024','2024'),
 ('router','protech','Network Router','Test','RT2','rt2','verified','network router',19000,0.25,'2024','2024')`);
  let requests = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      if (++requests > 1) return new Response(null, { status: 503 });
      const raw = await (await fake()('')).json();
      const message = raw.output[0].content[0];
      const out = JSON.parse(message.text);
      out.items = [{ ...out.items[0], productId: 'ap', room: 'Loft', citations: [rec.split('.')[0]] }];
      out.searches = ['Network router'];
      message.text = JSON.stringify(out);
      return Response.json(raw);
    }),
  );
  const data = normalizePlaudPayload({ id: 'recording', title: 'Afternoon', summary:'The consultation covered networking in the Loft.', transcript: 'Hello Taylor. ' + rec });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  const r = await processConsultation(db, consultation.id);
  expect(r?.status, r?.reason ?? undefined).toBe('draft_ready');
  const [run] = (await db.execute(sql`select report from proposals.estimate_runs`)).rows;
  expect(requests).toBe(2);
  expect(run.report).toMatchObject({
    hours: 3.3,
    laborCents: 97_350,
    completeness: { status: 'incomplete', wiring: { runs: 2, provisionalRuns: 2, unresolved: 1, crewHours: 2.3 } },
    items: [{ sku: 'AP8' }],
    revisions: [{ added: [], notes: [expect.stringContaining('HTTP 503')] }],
  });
  const [q] = (await db.execute(sql`select content from proposals.quotes`)).rows;
  const content = JSON.parse(String(q.content));
  const { calculateQuote } = await import('@shared/proposals/calc');
  expect(calculateQuote(content).totalCents).toBe((run.report as { totalCents: number }).totalCents);
  expect(content.lines.filter((l: { kind: string }) => l.kind === 'labor')).toMatchObject([{ quantity: 2.3 }]);
});

it('carries shared prewire labor and repair boundaries into a draft without exposing internal comparisons', async () => {
  const evidence = 'Pull two cables to each of two speakers together through the attic.';
  const fetch = vi.fn(async () => {
    const raw = await (await fake()('')).json();
    const message = raw.output[0].content[0];
    const out = JSON.parse(message.text);
    out.title = 'Whole-home audio';
    out.prewire = [
      {
        room: 'Den',
        endpoint: 'speaker',
        status: 'new',
        locations: 2,
        cablesPerLocation: 2,
        path: 'shared',
        access: 'attic',
        transition: false,
        cuts: false,
        evidence,
      },
    ];
    message.text = JSON.stringify(out);
    return Response.json(raw);
  });
  vi.stubGlobal('fetch', fetch);
  const data = normalizePlaudPayload({
    id: 'prewire',
    title: 'Afternoon',
    transcript: transcript + ' ' + evidence + ' Can you patch and paint?',
    summary: 'The walkthrough covered prewire for four cables. Check the final instructions on patching.',
  });
  data.recordedAt = at;
  const { consultation } = await fileRecording(db, data, 'plaud');
  const r = await processConsultation(db, consultation.id);
  expect(r?.status, r?.reason ?? undefined).toBe('draft_ready');
  const [run] = (await db.execute(sql`select report from proposals.estimate_runs`)).rows;
  expect(run.report).toMatchObject({
    version: ESTIMATE_VERSION,
    sourceCounts: { transcriptExcerpts: expect.any(Number), recorderSummaryExcerpts: 2 },
    hours: 2.75,
    laborCents: 81125,
    laborMix: { reference: null, equipmentRatio: 81125 / 10000, laborShare: 81125 / 91125 },
  });
  const [q] = (await db.execute(sql`select content from proposals.quotes`)).rows;
  const quote = JSON.parse(String(q.content));
  expect(quote.assumptions).toContain('separate estimate');
  expect(quote.lines.filter((l: { kind: string }) => l.kind === 'labor')).toMatchObject([
    { quantity: 1.75, priceCents: 29500 },
  ]);
  expect(String(q.content)).not.toContain('laborMix');
  expect(String(q.content)).not.toContain(evidence);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('privately previews a saved PLAUD consultation once with both sources and leaves the recording alone', async () => {
  const adminUser = await createUser({ email: 'preview-admin@example.com', role: 'admin' });
  const editorUser = await createUser({ email: 'preview-editor@example.com', role: 'project_manager' });
  const admin = await loggedIn(adminUser.email);
  const mint = async (userId: string, scope: string) =>
    (await admin.post('/api/admin/tokens').send({ userId, name: 'Private preview test', scopes: [scope] }).expect(201)).body.token;
  const adminToken = await mint(adminUser.id, 'proposals:write');
  const editorToken = await mint(editorUser.id, 'proposals:write');
  const readToken = await mint(adminUser.id, 'proposals:read');
  const call = (name: string, args: object, token = adminToken) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + token).send(args);
  const name = 'proposals_preview_consultation_estimate';
  const summary = 'PRIVATE_SUMMARY. Client asked for speakers in the Den.';
  const [recording] = await db.insert(consultations).values({
    source: 'zapier', title: 'Private visit', status: 'needs_person',
    transcript: spoken + ' Keep the existing television.',
    summary,
  }).returning();
  const args = { consultationId: recording!.id, requestId: randomUUID() };
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  for (const token of [editorToken, readToken]) await call(name, args, token).expect(403);
  await call(name, { ...args, summary: 'Editor supplied override' }).expect(400);
  await call(name, { ...args, consultationId: randomUUID() }).expect(400);
  expect(fetch).not.toHaveBeenCalled();

  const preview = (await call(name, args).expect(200)).body.result;
  expect(preview).toEqual({ digest: expect.stringMatching(/^[a-f0-9]{64}$/), status: 'completed' });
  expect((await call(name, args).expect(200)).body.result).toEqual(preview);
  expect(fetch).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)).input);
  expect(payload.transcript).toEqual(expect.arrayContaining([
    expect.stringContaining(spoken), expect.stringContaining('Keep the existing television.'),
  ]));
  expect(JSON.stringify(payload.recorderSummary)).toContain('PRIVATE_SUMMARY');
  const { run } = (await call('proposals_blind_result', { digest: preview.digest }).expect(200)).body.result;
  expect(run.report).toMatchObject({
    customer: null, engineering: { searches: 0 }, items: [{ sku: 'SPK1', evidence: '' }],
    sourceCounts: { transcriptExcerpts: payload.transcript.length, recorderSummaryExcerpts: payload.recorderSummary.length },
  });
  expect((await db.select().from(consultations).where(eq(consultations.id, recording!.id)))[0]).toEqual(recording);
  expect((await db.execute(sql`select id from proposals.quotes`)).rows).toHaveLength(0);
});

it('runs an admin-only blind calibration once, without job, opportunity, transcript import, comparison or web research', async () => {
  const path = '/api/proposals/os/consultations/estimates/blind';
  await createUser({ email: 'admin@example.com', role: 'admin' });
  await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const admin = await loggedIn('admin@example.com');
  const pm = await loggedIn('pm@example.com');
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  const body = {
    requestId: randomUUID(),
    transcript:
      'Transcript for calibration. ' +
      spoken +
      '\n' +
      'Quiet pause in the walk through.\n'.repeat(2600) +
      'End of original recording.',
  };
  await pm.post(path).send(body).expect(403);
  await admin
    .post(path)
    .send({ ...body, quoteId: 'contamination' })
    .expect(400);
  const source = 'blind:' + createHash('sha256').update(body.transcript).digest('hex');
  const old = { version: 3, items: [{ sku: 'SECRET_V3' }], hours: 123 };
  await db.execute(sql`insert into proposals.estimate_runs(kind,source_id,tenant_id,request_id,status,report,cost_micros)
    values('studio',${source},'protech',${randomUUID()},'completed',${JSON.stringify(old)}::jsonb,20000)`);
  const res = await admin.post(path).send(body).expect(200);
  const { digest, run } = res.body;
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(run).toMatchObject({
    status: 'completed',
    report: {
      customer: null,
      recordedAt: null,
      benchmark: null,
      history: { eligible: 0, matches: [], adjustments: [] },
      engineering: { status: 'local', searches: 0 },
      rateCents: 29500,
      items: [{ sku: 'SPK1', evidence: '' }],
      hours: 1,
    },
  });
  expect(run.report.version).toBe(ESTIMATE_VERSION);
  expect(run.report.standards.applications).toContainEqual(
    expect.objectContaining({ topic: 'Speakers and amplification' }),
  );
  expect(run.report.completeness.wiring.runs).toBe(0);
  expect(run.report.previous).toBeUndefined();
  expect(fetch.mock.calls[0][1]?.body).not.toContain('SECRET_V3');
  expect(fetch.mock.calls[0][1]?.body).not.toContain('$295');
  const snapshots = (
    await db.execute(sql`select report from proposals.estimate_runs where source_id=${source} order by started_at`)
  ).rows;
  expect(snapshots.map((r) => r.report)).toEqual([old, run.report]);
  expect(
    (
      await admin
        .post(path)
        .send({ ...body, requestId: randomUUID() })
        .expect(200)
    ).body.run.id,
  ).toBe(run.id);
  expect((await admin.get(path + '/' + digest).expect(200)).body.run).toEqual(run);
  await pm.get(path + '/' + digest).expect(403);
  await admin.get(path + '/invalid').expect(400);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1]?.body).toContain('End of original recording.');
  const recorderSummary = 'Recorder recap for the original den speakers.';
  const full = { ...body, requestId: randomUUID(), recorderSummary };
  await pm.post(path).send(full).expect(403);
  await admin.post(path).send({ ...full, expected: 'quote' }).expect(400);
  const withNotes = (await admin.post(path).send(full).expect(200)).body;
  expect(withNotes.digest).toBe(createHash('sha256')
    .update('plaud-preview-v1:' + JSON.stringify([body.transcript, recorderSummary])).digest('hex'));
  expect(withNotes.run.status).toBe('completed');
  expect(fetch.mock.calls[1][1]?.body).toContain(recorderSummary);
  const instructions = JSON.parse(String(fetch.mock.calls[1][1]?.body)).instructions;
  expect(instructions).toContain('An old unit being removed');
  expect(instructions).toContain('separate camera and network platform decisions');
  expect(JSON.stringify(withNotes.run)).not.toContain(recorderSummary);
  expect((await admin.post(path).send(full).expect(200)).body.run.id).toBe(withNotes.run.id);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await db.select().from(customers)).toHaveLength(0);
  expect(await db.select().from(consultations)).toHaveLength(0);
  expect(
    (
      await db.execute(
        sql`select id from proposals.quotes union all select id from proposals.opportunities union all select id from proposals.transcripts`,
      )
    ).rows,
  ).toHaveLength(0);
});

it.each([true, false])(
  'rejoins split Plaud metadata and speech once (metadata first %s) and protects client notes',
  async (metadataFirst) => {
    const fetch = fake();
    vi.stubGlobal('fetch', fetch);
    const time = { recordedAt: at.toISOString() };
    const speech = { transcript, summary:'The owner asked about two speakers in the Den.' };
    for (const [id, title] of [
      ['work', 'New recording'],
      ['personal', '[Client] Aftercare'],
    ]) {
      const first = normalizePlaudPayload({ id, title, ...(metadataFirst ? time : speech) });
      const second = normalizePlaudPayload({ id, ...(metadataFirst ? speech : time) });
      const filed = await fileRecording(db, first, 'plaud');
      expect(filed.consultation.status).toBe('needs_person');
      const next = await fileRecording(db, second, 'plaud');
      if (id === 'personal') {
        expect(next.consultation.status).toBe('needs_person');
        continue;
      }
      expect(next.consultation.title).toMatch(/^\[Sales\]/);
      expect((await processConsultation(db, filed.consultation.id))?.status).toBe('draft_ready');
      expect((await fileRecording(db, second, 'plaud')).updated).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await db.execute(sql`select id from proposals.quotes`)).rows).toHaveLength(1);
  },
);

it('delivers a signed sales consultation into the worker, reuses the contact, and preserves speech on a priced revision', async () => {
  const { generateWebhookSecret } = await import('../../server/proposals/consultations/settings');
  const { setIntegrationSetting } = await import('../../server/integrations/settings');
  const { app } = await import('./helpers');
  const { default: request } = await import('supertest');
  const { createHmac } = await import('node:crypto');
  const reviewer = await createUser({ email: 'review@example.com', role: 'admin' });
  const user = await loggedIn('review@example.com');
  const key = await generateWebhookSecret(db, null);
  await setIntegrationSetting(db, 'plaud', { enabled: true }, null);
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  const payload = JSON.stringify({ id: 'fresh', title: 'Home visit', recordedAt: at.toISOString(), transcript, summary:'Client requested two Den speakers.' });
  const signature = createHmac('sha256', key).update(payload).digest('hex');
  const submit = () =>
    request(app).post('/api/webhooks/plaud').type('json').set('X-Signature', signature).send(payload);
  const initial = await submit().expect(201);
  await submit().expect(200);
  expect(fetch).toHaveBeenCalledTimes(1);
  const path = '/api/proposals/os/consultations';
  const queue = (await user.get(path).expect(200)).body;
  expect(queue.automation).toMatchObject({
    enabled: true,
    receiver: true,
    openai: true,
    lastRecordingAt: expect.any(String),
    lastProposalUpdatedAt: expect.any(String),
  });
  expect(JSON.stringify(queue.automation)).not.toContain(key);
  const id = initial.body.consultationId;
  const [old] = await db.select().from(consultations);
  expect(old.status).toBe('draft_ready');
  const notes = 'This is an existing home. The two Den speakers use existing cable.';
  await user.post(path + '/' + id + '/redraft').send({ notes }).expect(400);
  expect(fetch).toHaveBeenCalledTimes(1);
  const response = await user
    .post(path + '/' + id + '/redraft')
    .send({ notes, confirmLive: true })
    .expect(200);
  expect(response.body.status, response.body.statusReason).toBe('draft_ready');
  const [revised] = await db.select().from(consultations);
  expect(revised.transcript).toBe(old.transcript);
  expect(revised.quoteId).not.toBe(old.quoteId);
  expect(revised.operatorNotes).toBe(notes);
  expect(JSON.stringify(fetch.mock.calls.at(-1))).toContain('existing cable');
  expect(await db.select().from(customers)).toHaveLength(1);
  expect((await db.execute(sql`select status from proposals.quotes`)).rows).toHaveLength(2);
  const quoteId = revised.quoteId!;
  const expectedFingerprint = (await user.get('/api/proposals/proposals?quoteId=' + quoteId).expect(200)).body.current
    .fingerprint;
  const pub = await user.post('/api/proposals/proposals').send({ quoteId, expectedFingerprint, action: 'present' });
  expect(pub.status, pub.text.slice(0, 300)).toBe(201);
  await user
    .post('/api/proposals/proposals/' + pub.body.publication.id + '/accept')
    .send({ expectedFingerprint, approverName: 'Taylor', note: 'Test approval', acknowledgeOffline: true })
    .expect(200);
  const [job] = (
    await db.execute(
      sql`select core_project_id,materials_project_id from proposals.job_handoffs where quote_id=${quoteId}`,
    )
  ).rows;
  const read = async () =>
    (
      await user
        .post('/api/agent/tools/projects_get_technician_checklist')
        .send({ id: job.materials_project_id })
        .expect(200)
    ).body.result;
  const pending = await read();
  expect(pending.workRelease).toBe('pending_deposit');
  expect(JSON.stringify(pending.checklist.sections)).toContain('Test speaker');
  expect(
    (await db.execute(sql`select job_id from rackbuilder.draft_requests where job_id=${job.core_project_id}`)).rows,
  ).toHaveLength(1);
  const [deposit] = (
    await db.execute(
      sql`select id,amount_cents from core.invoice_milestones where job_id=${job.core_project_id} and trigger='acceptance' and archived_at is null`,
    )
  ).rows;
  const { recordManualPayment } = await import('../../server/money/payments');
  await recordManualPayment(db, {
    method: 'check',
    milestoneId: String(deposit.id),
    amountCents: Number(deposit.amount_cents),
    userId: reviewer.id,
  });
  expect((await read()).workRelease).toBe('released');
});

it('allows a proposal editor to request one private draft through the tool and replays a duplicate without a second charge', async () => {
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  await createUser({ email: 'draft@example.com', role: 'admin' });
  const user = await loggedIn('draft@example.com');
  const base = '/api/agent/tools/consultations_';
  const data = { confirmLive: true, title: 'Den', transcript: transcript + ' Existing cables stay.' };
  const first = await user
    .post(base + 'draft')
    .send(data)
    .expect(200);
  const second = await user
    .post(base + 'draft')
    .send(data)
    .expect(200);
  expect(first.body.result.id).toBeTruthy();
  expect(first.body.result.draft.lines[0].quantity).toBe(2);
  expect(first.body.result.id).toBe(second.body.result.id);
  expect(fetch).toHaveBeenCalledTimes(1);
  const list = await user
    .post(base + 'list')
    .send({})
    .expect(200);
  expect(list.body.result.automation).toMatchObject({
    enabled: false,
    receiver: false,
    openai: true,
    lastRecordingAt: null,
  });
  expect((await db.execute(sql`select id from proposals.estimate_runs`)).rows).toHaveLength(1);
});

it('serializes paid blind replays across recordings without blocking normal drafts or duplicate reads', async () => {
  const { claimEstimate, finishEstimate } = await import('../../server/proposals/consultations/estimate-store');
  const keys = ['blind:a', 'blind:b'];
  const claims = await Promise.allSettled(keys.map((key) => claimEstimate(db, 'studio', key, randomUUID())));
  const win = claims.findIndex((r) => r.status === 'fulfilled');
  expect(win).toBeGreaterThanOrEqual(0);
  const winner = claims[win];
  if (winner.status !== 'fulfilled' || !winner.value) throw new Error('Missing claim');
  expect(claims[1 - win]).toMatchObject({ status: 'rejected', reason: { code: 'calibration_busy' } });
  expect(await claimEstimate(db, 'studio', keys[win], randomUUID())).toBeUndefined();
  expect(await claimEstimate(db, 'native', 'normal', randomUUID())).toBeTruthy();
  await finishEstimate(db, winner.value, null, 'Test failure');
  expect(await claimEstimate(db, 'studio', keys[1 - win], randomUUID())).toBeTruthy();
  await db.execute(sql`update proposals.estimate_runs set started_at = now()-interval '7 minutes' where kind='studio'`);
  expect(await claimEstimate(db, 'studio', keys[win], randomUUID())).toBeTruthy();
});

it('builds the consultation from cited functions even when the specialty shortlist misses the components', async () => {
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,labor_hours,created_at,updated_at)
   values ('panel','protech','ProSeries Alarm Panel','Resideo','QC-PROA7PLUS-FA','proa7plus','verified','zzzzz',56000,2.5,'2024','2024'),
          ('cell','protech','Cellular communicator','Resideo','QC-PROLTE-A2','prolte','verified','zzzzz',12000,0.25,'2024','2024'),
          ('ap','protech','Indoor Wireless Access Point','Araknis','AN-520-AP-I','an520api','verified','access point',45000,0.5,'2024','2024'),
          ('wire','protech','Cat 6 Cable (1,000 ft)','Wirepath','NST-CAT6-1000-BLU','nstcat6','verified','zzzzz',35000,0.01,'2024','2024'),
          ('wrong','protech','Indoor Cat 6 Cable','UniFi','U-CABLE-C6-CMR','ucable','verified','cat 6 cable',25000,0,'2024','2024')`);
  const fetch = vi.fn(async (_url: string, req?: RequestInit) => {
    const response = await (await fake()('')).json();
    const row = response.output[0].content[0];
    row.text = JSON.stringify({
      ...JSON.parse(row.text),
      items: [],
      requirements: ['alarm', 'ap', 'dataWire'].map((role, i) => ({
        role,
        cites: [i + 1, 99999],
        anchor: ['new alarm system', 'new access point', 'new Cat six cable'][i],
        room: 'Den',
        state: 'include',
        model: '',
        quantity: 1,
      })),
      prewire: [],
      options: [],
      searches: [],
    });
    return Response.json(response);
  });
  vi.stubGlobal('fetch', fetch);
  await createUser({ email: 'owner@example.com', role: 'admin' });
  const admin = await loggedIn('owner@example.com');
  const result = await admin
    .post('/api/proposals/os/consultations/estimates/blind')
    .send({
      requestId: randomUUID(),
      transcript:
        'Install a new alarm system. Install a new access point in the den. Pull one new Cat six cable to the access point before drywall.',
    })
    .expect(200);
  const body = JSON.parse(String(fetch.mock.calls[0][1]?.body));
  expect(body.text.format.schema.required).toContain('requirements');
  const request = JSON.parse(body.input);
  expect(request.transcript[0]).toBe('[1] Install a new alarm system.');
  expect(request.products.map((p: { id: string }) => p.id)).not.toContain('cell');
  const r = result.body.run.report;
  expect(result.body.run.status, result.body.run.error).toBe('completed');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(r.items.map((i: { sku: string }) => i.sku).sort()).toEqual([
    'AN-520-AP-I',
    'NST-CAT6-1000-BLU',
    'QC-PROA7PLUS-FA',
    'QC-PROLTE-A2',
  ]);
  expect(r.completeness.wiring.runs).toBe(1);
  expect(r.hours).toBeGreaterThan(3.25);
  expect(r.questions.join(' ')).not.toContain('Confirm the scope and select');
  expect(r.completeness.status).toBe('incomplete');
});

it('isolates consultation sandbox retries, never materializes sales records and requires explicit live drafting', async () => {
  const admin = await createUser({ email: 'sandbox-admin@example.com', role: 'admin' });
  const editor = await createUser({ email: 'sandbox-editor@example.com', role: 'project_manager' });
  const session = await loggedIn(admin.email);
  const mint = async (userId: string) =>
    (await session.post('/api/admin/tokens').send({
      userId, name: 'Sandbox test', scopes: ['proposals:write'],
    }).expect(201)).body.token;
  const token = await mint(admin.id);
  const editorToken = await mint(editor.id);
  const call = (name: string, args: object, auth = token) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', 'Bearer ' + auth).send(args);
  const [recording] = await db.insert(consultations).values({
    source: 'paste', title: 'Private sandbox test', status: 'needs_person',
    transcript, operatorNotes: 'Excluded from sandbox evidence.',
  }).returning();
  const args = { consultationId: recording!.id, requestId: randomUUID() };
  const name = 'proposals_sandbox_estimate';
  const fetch = fake();
  vi.stubGlobal('fetch', fetch);
  await call('consultations_draft', { id: recording!.id, revise: true }).expect(400);
  await call(name, args, editorToken).expect(403);
  await call(name, { ...args, confirmPaid: true, customerId: randomUUID() }).expect(400);
  const ready = (await call(name, args).expect(200)).body.result;
  expect(ready).toMatchObject({ status: 'ready', hasSummary: false, paidRunStarted: false });
  const lookup = { sandboxId: ready.sandboxId };
  await call('proposals_sandbox_result', lookup, editorToken).expect(403);
  expect((await call('proposals_sandbox_result', lookup).expect(200)).body.result.run).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++) {
    const run = (await call(name, { ...args, confirmPaid: true }).expect(200)).body.result;
    expect(run).toEqual({ ...lookup, status: 'completed' });
  }
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0]?.[1]?.body).not.toContain('Excluded from sandbox evidence');
  const result = (await call('proposals_sandbox_result', lookup).expect(200)).body.result;
  expect(result.run.report).toMatchObject({
    customer: null, benchmark: null, engineering: { searches: 0 }, items: [{ sku: 'SPK1', evidence: '' }],
  });
  expect((await call('proposals_blind_result', { digest: ready.sandboxId }).expect(200)).body.result.run).toBeNull();
  expect((await call('proposals_list_estimates', {}).expect(200)).body.result.items).toEqual([]);
  expect(await db.select().from(consultations)).toEqual([recording]);
  expect((await db.execute(sql`select id from proposals.quotes union all select id from proposals.opportunities
    union all select id from proposals.transcripts`)).rows).toEqual([]);
});
