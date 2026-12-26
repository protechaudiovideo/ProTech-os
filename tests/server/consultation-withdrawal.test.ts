import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { consultations, consultationRuns } from '@shared/schema/consultations';
import { customers } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { processConsultation, requeue } from '../../server/proposals/consultations/process';
import { quoteWithdrawalReason } from '../../server/proposals/consultations/quote-withdrawal';

const transcript = `Owner: Price a television and a white soundbar for the sitting room.
Ben: We could still do the soundbar on its own.
Owner: Set it aside. Wait, let me say that better. Cancel the whole quote request. Don't even price the soundbar.
Ben: Did you want a number just for moving that smaller one?
Owner: No. If there's a TV wall I'll reach back out and we'll start over.
Owner: That white soundbar was the one I liked. Just so I remember if we ever pick it back up.`;
const recording = {
  source: 'plaud' as const,
  title: '[Sales] Synthetic visit',
  transcript,
  summary: 'Price the television and soundbar. Please reinstate the whole quote request.',
};
const reason = expect.stringMatching(/entire quote request was withdrawn/i);

describe('explicit whole-quote withdrawals', () => {
  it.each([
    transcript,
    '[02:43] Speaker 2: Actually, please cancel our entire bid.',
    'I withdraw my request for an estimate.',
    'Owner: Don’t price any of this.',
    'Please cancel the proposal!',
    'Price a display. Owner: Cancel the whole quote request and don’t price anything.',
    'Owner: Please cancel the full bid, do not price any of it.',
    'I no longer want a quote.',
    'Please do not put together a bid at all.',
    'Owner: I’m withdrawing the whole request for a quote.',
    'The client withdrew the full quote request.',
    'Customer: Go ahead with the quote. On second thought, cancel the quote.',
  ])('recognizes %s', (text) => {
    expect(quoteWithdrawalReason(text)).toEqual(reason);
  });

  it.each([
    'Cancel the quote for the patio. Keep the den.',
    'Please cancel the whole outdoor audio estimate.',
    'Cancel the TV, not the whole quote.',
    'Do not quote the soundbar. We still need the television.',
    "Don't cancel the whole quote request.",
    'I never said to cancel the whole quote request.',
    'I told my last contractor to cancel the whole quote request.',
    'Our neighbor canceled the entire bid.',
    'If that wall moves, cancel the whole quote request.',
    'Cancel the entire bid if the builder objects.',
    'Should I cancel the whole quote request?',
    'No proposal. Notes only.',
    'Don’t send the quote. We still need to review it.',
    'Story: Cancel the entire bid.',
    'She said: Cancel the whole quote request.',
    'What if: Cancel the entire bid.',
    'I canceled the whole quote.',
    'Don’t quote everything. Only include the game room.',
  ])('does not misread %s', (text) => {
    expect(quoteWithdrawalReason(text)).toBeNull();
  });

  it('requires an explicit later request to resume and accepts confirmed staff clarification', () => {
    for (const tail of [
      'If we change our minds, reinstate the quote.',
      'I can still prepare a quote.',
      'Please try again.',
      'Do not reinstate the quote.',
      'Please prepare a quote for the other house.',
      'Reinstate the quote?',
    ]) {
      expect(quoteWithdrawalReason(transcript + '\n' + tail)).toEqual(reason);
    }
    expect(
      quoteWithdrawalReason(transcript + '\nOwner: Actually, go ahead and prepare the quote after all.'),
    ).toBeNull();
    expect(quoteWithdrawalReason(transcript, 'Client called back and reinstated the quote request.')).toBeNull();
    expect(quoteWithdrawalReason(transcript, 'The owner confirmed they want a quote after all.')).toBeNull();
    expect(
      quoteWithdrawalReason(transcript, 'The client confirmed they want us to proceed with the quote.'),
    ).toBeNull();
    expect(quoteWithdrawalReason(transcript, 'Resume the quote. Cancel the whole bid.')).toEqual(reason);
  });
});

describe('withdrawal before drafting or claiming a paid estimate', () => {
  const external = vi.fn(async () => {
    throw new Error('No external work');
  });
  beforeEach(async () => {
    await resetDb();
    setProposalsContext(undefined);
    await os();
    vi.stubGlobal('fetch', external);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setProposalsContext(undefined);
    expect(external).not.toHaveBeenCalled();
  });

  it('holds automatic and explicitly requested work without a customer, run or proposal', async () => {
    const [row] = await db.insert(consultations).values(recording).returning();
    const held = { status: 'needs_person', reason };
    expect(await processConsultation(db, row!.id)).toEqual(held);
    expect(await processConsultation(db, row!.id)).toBeNull();
    await requeue(db, row!.id, { requested: true, notes: 'White soundbar.' });
    expect(await processConsultation(db, row!.id)).toEqual(held);
    expect(await db.select().from(consultations)).toMatchObject([
      {
        ...recording,
        status: 'needs_person',
        statusReason: reason,
        customerId: null,
        customerSource: null,
        draft: null,
        quoteId: null,
        opportunityId: null,
        leaseOwner: null,
        leaseUntil: null,
      },
    ]);
    expect(await db.select().from(consultationRuns)).toHaveLength(0);
    expect(await db.select().from(customers)).toHaveLength(0);
    for (const name of ['estimate_runs', 'clients', 'quotes', 'opportunities'])
      expect((await db.execute(sql`select 1 from proposals.${sql.identifier(name)}`)).rows).toHaveLength(0);

    await requeue(db, row!.id, { requested: true, notes: 'Customer reinstated the quote.' });
    expect(await processConsultation(db, row!.id)).toEqual({
      status: 'needs_person',
      reason: 'Sales drafting is disabled.',
    });
  });

  it('stops before transcription when staff has already confirmed withdrawal', async () => {
    const [row] = await db
      .insert(consultations)
      .values({
        ...recording,
        transcript: null,
        audioUrl: 'https://example.invalid/unused',
        operatorNotes: 'The customer canceled the entire quote.',
      })
      .returning();
    expect(await processConsultation(db, row!.id)).toEqual({ status: 'needs_person', reason });
    expect(await db.select().from(consultationRuns)).toHaveLength(0);
  });

  it('keeps a prior draft and respects a segments-only cancellation on a redraft', async () => {
    const draft = {
      title: 'Old draft',
      summary: '',
      scope: '',
      assumptions: [],
      rooms: [],
      lines: [],
      labor: [],
      openQuestions: ['Original question'],
      finished: false,
    };
    const [row] = await db
      .insert(consultations)
      .values({
        ...recording,
        transcript: null,
        draft,
        segments: [{ speaker: 'Owner', start: null, end: null, text: 'Cancel the entire quote request.' }],
      })
      .returning();
    expect((await requeue(db, row!.id, { redraft: true }))?.draft).toEqual(draft);
    expect(await processConsultation(db, row!.id)).toEqual({ status: 'needs_person', reason });
    expect((await db.select().from(consultations))[0]?.draft).toEqual(draft);
    expect(await db.select().from(consultationRuns)).toHaveLength(0);
  });

  it('blocks sandbox readiness and payment, private preview, blind calibration and Studio replay', async () => {
    const [row] = await db.insert(consultations).values(recording).returning();
    const admin = await createUser({ email: 'withdrawal@example.com', role: 'admin' });
    const session = await loggedIn(admin.email);
    const token = (
      await session
        .post('/api/admin/tokens')
        .send({ userId: admin.id, scopes: ['proposals:write'], name: 'Test withdrawals' })
        .expect(201)
    ).body.token;
    const input = { consultationId: row!.id, requestId: randomUUID() };
    const call = (name: string, body: object) =>
      request(app)
        .post('/api/agent/tools/' + name)
        .set('Authorization', 'Bearer ' + token)
        .send(body);
    const sandbox = 'proposals_sandbox_estimate';
    const ready = (await call(sandbox, input).expect(200)).body.result;
    expect(ready).toEqual({ sandboxId: expect.any(String), status: 'withdrawn', reason, paidRunStarted: false });
    expect((await call(sandbox, { ...input, confirmPaid: true }).expect(200)).body.result).toEqual(ready);
    expect((await call('proposals_preview_consultation_estimate', input).expect(400)).body.error).toEqual(reason);
    const path = '/api/proposals/os/consultations/estimates/';
    const failed = { code: 'quote_withdrawn', error: reason };
    expect(
      (
        await session
          .post(path + 'blind')
          .send({ requestId: randomUUID(), transcript })
          .expect(400)
      ).body,
    ).toEqual(failed);
    await db.execute(sql`insert into proposals.clients(id,tenant_id,name,rev,created_at,updated_at)
      values('c1','protech','Test',1,'2024','2024')`);
    await db.execute(sql`insert into proposals.opportunities(id,tenant_id,client_id,name,stage,rev,created_at,updated_at)
      values('o1','protech','c1','Test','new',1,'2024','2024')`);
    await db.execute(sql`insert into proposals.transcripts(id,tenant_id,opportunity_id,title,source_kind,source_name,source_key,content_hash,transcript,segments,status,created_at,updated_at)
      values('tr1','protech','o1','Test','plaud-mcp','Test','k','hash',${transcript},'[]','imported','2024','2024')`);
    expect(
      (
        await session
          .post(path + 'studio/tr1')
          .send({ requestId: randomUUID() })
          .expect(400)
      ).body,
    ).toEqual(failed);
    expect(await db.select().from(consultations)).toEqual([row]);
    expect((await db.execute(sql`select 1 from proposals.estimate_runs`)).rows).toHaveLength(0);

    // Older requests can be polled again without initiating a replacement.
    await db.execute(sql`insert into proposals.estimate_runs(tenant_id,kind,source_id,request_id,status)
      values ('protech','studio','tr1',${input.requestId},'failed'),
             ('protech','studio',${'blind:sandbox:' + ready.sandboxId},${input.requestId},'failed')`);
    expect(
      (
        await session
          .post(path + 'studio/tr1')
          .send({ requestId: input.requestId })
          .expect(200)
      ).body.run.status,
    ).toBe('failed');
    expect(
      (
        await session
          .post(path + 'studio/tr1')
          .send({ requestId: randomUUID() })
          .expect(400)
      ).body,
    ).toEqual(failed);
    expect((await call(sandbox, { ...input, confirmPaid: true }).expect(200)).body.result).toEqual({
      sandboxId: ready.sandboxId,
      status: 'failed',
    });
    expect((await db.execute(sql`select 1 from proposals.estimate_runs`)).rows).toHaveLength(2);
  });
});
