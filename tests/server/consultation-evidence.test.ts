import { createHmac } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { customers, inboxItems } from '@shared/schema';
import { consultations, consultationRuns } from '@shared/schema/consultations';
import { NOTES_ONLY } from '@shared/consultations';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { checkSalesKey, pasteKey } from '../../server/proposals/consultations/settings';
import { fileRecording, normalizePlaudPayload } from '../../server/proposals/consultations/intake';
import { processConsultation, requeue, runConsultationWorker } from '../../server/proposals/consultations/process';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const transcript = 'Owner: Install two speakers in the Den. Keep our original television.';
const summary = 'The homeowner requested Den speakers and plans to keep the television.';
const title = '[Sales] Den walkthrough';
const file = (data: object) => fileRecording(db, normalizePlaudPayload({ id: 'unit-1', ...data }), 'plaud');
const rows = () => db.select().from(consultations);
const simulated = vi.fn(async (_url: string, _opts?: RequestInit) => Response.json({
  status: 'completed', usage: { input_tokens: 300, output_tokens: 120 }, output: [{ type: 'message', content: [
    { type: 'output_text', text: JSON.stringify({ title:'Sound', summary:'Audio in the Den.', scope:'Den audio.',
      items:[], questions:['Which speaker model should we use?'], assumptions:[] }) },
  ] }],
}));

beforeEach(async () => {
  await resetDb();
  vi.stubGlobal('fetch', simulated.mockClear());
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  resetEnvCache();
  setProposalsContext(undefined);
  await os();
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,created_at,updated_at)
    values ('spk','protech','Test speaker','Test','SPK1','spk1','verified','test speaker',5000,'2026-01-01','2026-01-01')`);
  await pasteKey(db, 'openai', 'sk-local-fixture-only-123456', null);
  await checkSalesKey(db, async () => ({ passed:true }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
  setProposalsContext(undefined);
});

async function idle() {
  expect((await runConsultationWorker(db, 60_000)).processed).toBe(0);
  expect(simulated).not.toHaveBeenCalled();
  expect(await db.select().from(consultationRuns)).toHaveLength(0);
  expect(await db.select().from(customers)).toHaveLength(0);
  expect(await db.select().from(inboxItems)).toHaveLength(0);
  expect((await db.execute(sql`select 1 from proposals.estimate_runs union all select 1 from proposals.quotes`)).rows).toHaveLength(0);
}

it.each([true, false])('waits for both sources and processes one delivery once (summary first %s)', async summaryFirst => {
  const user = await createUser({ email:'recordings@example.test', role:'admin' });
  const admin = await loggedIn(user.email);
  const secret = (await admin.post('/api/admin/integrations/plaud/secret').send({}).expect(200)).body.secret;
  await admin.patch('/api/admin/integrations/plaud').send({ enabled:true }).expect(200);
  const post = (fields: object) => {
    const body = JSON.stringify({ file_id:'fixture-01', ...fields });
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    return request(app).post('/api/webhooks/plaud').type('json').set('X-Signature', signature).send(body);
  };
  const first = { title, ...(summaryFirst ? {summary} : {transcript}) };
  const finish = summaryFirst ? {transcript} : {detailed_summary:summary};
  const id = (await post(first).expect(201)).body.consultationId;
  expect(await rows()).toMatchObject([{id, status:'needs_person', attempts:0,
    statusReason:expect.stringMatching(summaryFirst ? /complete transcript/i : /detailed summary/i)}]);
  await post(first).expect(200);
  await idle();
  const delivered = await Promise.all([post(finish), post(finish)]);
  expect(delivered.map(r=>r.body.status).sort()).toEqual(['duplicate','updated']);
  expect(delivered.every(r=>r.body.consultationId === id)).toBe(true);
  expect(await rows()).toMatchObject([{ id, transcript, summary }]);
  expect(await db.select().from(consultationRuns)).toMatchObject([{kind:'draft'}]);
  expect((await db.execute(sql`select id from proposals.estimate_runs`)).rows).toHaveLength(1);
  const calls = simulated.mock.calls.length;
  expect(calls,(await rows())[0]?.statusReason ?? undefined).toBeGreaterThan(0);
  const input = JSON.parse(JSON.parse(String(simulated.mock.calls[0]![1]!.body)).input);
  expect(input.recorderSummary).toContain(summary);
  expect(input.transcript.join(' ')).toContain('Keep our original television.');
  await post(first).expect(200);
  await post(finish).expect(200);
  expect((await runConsultationWorker(db,60_000)).processed).toBe(0);
  expect(simulated).toHaveBeenCalledTimes(calls);
});

it('joins simultaneous parts of an existing sales recording without losing either or creating two runs', async () => {
  const {consultation} = await file({ title, audio_url:'https://example.invalid/audio' });
  await idle();
  await Promise.all([file({transcript}), file({summary})]);
  expect(await rows()).toMatchObject([{ transcript, summary, status:'received' }]);
  const results = await Promise.all([processConsultation(db, consultation.id), processConsultation(db, consultation.id)]);
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(await db.select().from(consultationRuns)).toHaveLength(1);
});

it('does not charge for missing evidence on retry, a legacy queue, or a request with staff notes', async () => {
  const [row] = await db.insert(consultations).values({source:'zapier', title, transcript, externalId:'plaud:unit-1'}).returning();
  expect((await processConsultation(db,row!.id))?.reason).toMatch(/detailed summary/i);
  await expect(requeue(db,row!.id,{ requested:true, notes:'Add a speaker.' })).rejects.toThrow(/detailed summary/i);
  await expect(requeue(db,row!.id,{ redraft:true })).rejects.toThrow(/detailed summary/i);
  await expect(requeue(db,row!.id)).rejects.toThrow(/detailed summary/i);
  await idle();
  expect((await file({summary})).consultation.status).toBe('received');
});

it('keeps a protected or historic recording out of the paid queue after enrichment', async () => {
  const old = new Date(Date.now() - 10*86400000);
  const {consultation} = await file({ title, transcript });
  await db.update(consultations).set({createdAt:old}).where(eq(consultations.id,consultation.id));
  expect((await file({summary})).consultation.status).toBe('needs_person');
  await file({id:'personal', title:'[Client] Walkthrough', transcript});
  expect((await file({id:'personal',summary})).consultation.statusReason).toBe(NOTES_ONLY);
  await idle();
});

it('does not treat summary text, a placeholder or an incomplete transcript as two pieces of evidence', async () => {
  const first = await file({title, data:{ summary:{text:summary} }});
  expect(first.consultation).toMatchObject({ summary, transcript:null, status:'needs_person' });
  expect((await file({transcript:'Processing...'})).updated).toBe(false);
  expect(() => normalizePlaudPayload({transcript, next_cursor:'more'})).toThrow(/incomplete transcript/i);
  await file({ id:'two',title, transcript, summary:'Pending' });
  await file({ id:'three',title, transcript, summary:transcript });
  await file({ id:'four',title, transcript, summary:'Private budget of $700.' });
  await idle();
});

it('protects the source and saved draft across conflicting replays and requests through both interfaces', async () => {
  const {consultation} = await file({title, transcript});
  await expect(file({summary, transcript:'An entirely different recording.'})).rejects.toThrow(/source changed/i);
  const draft = { title:'Earlier draft', summary:'', scope:'', assumptions:[], rooms:[], lines:[], labor:[], openQuestions:[], finished:false };
  await db.update(consultations).set({draft, operatorNotes:'Keep the existing scope.'}).where(eq(consultations.id,consultation.id));
  const admin = await createUser({ email:'estimates@example.test', role:'admin' });
  const session = await loggedIn(admin.email);
  const token = (await session.post('/api/admin/tokens').send({
    name:'Private estimate test', userId:admin.id, scopes:['proposals:write'],
  }).expect(201)).body.token;
  const tool = await request(app).post('/api/agent/tools/consultations_draft').set('Authorization', 'Bearer ' + token)
    .send({ id:consultation.id, confirmLive:true, revise:true, notes:'These are instructions, not source notes.' }).expect(200);
  expect(tool.body.result.error).toMatch(/detailed summary/i);
  const redraft = '/api/proposals/os/consultations/' + consultation.id + '/redraft';
  await session.post(redraft).send({ confirmLive:true, notes:'New instructions.' }).expect(400);
  expect(await rows()).toMatchObject([{draft, transcript, summary:null, operatorNotes:'Keep the existing scope.'}]);
  expect((await file({summary})).consultation.status).toBe('needs_person');
  await idle();
});
