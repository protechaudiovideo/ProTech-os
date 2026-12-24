import * as revisions from '../../server/proposals/meeting-revision';
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import request from 'supertest';
import { app, createUser, db, resetDb, loggedIn } from './helpers';
import { customers, apiTokens, inboxItems, engineeringSettings, meetingNotes } from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { environment } from '../../server/engineering/settings';
import { seal } from '../../server/lib/seal';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { setProposalsContext } from '../../server/proposals';
import { newProposalForCustomer } from '../../server/proposals/os/actions';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { DRAFTER_PRINCIPAL } from '../../server/proposals/consultations/materialize';
import { executeMutation } from '../../server/proposals/services/workspace';
import { getQuote, getTenant, listQuotes } from '../../server/proposals/services/repo';
import { listInbox } from '../../server/inbox/store';
import { queueMeeting, runMeetingQueue } from '../../server/inbox/meeting-flow';
import { createHash } from 'node:crypto';
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  vi.stubEnv('FIREFLIES_API_KEY', 'test-only');
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});
it.each(['new', 'partial', 'resumed', 'upgraded', 'unversioned', 'failed', 'preserve'])(
  'reconciles %s meetings without replaying answered actions',
  async (mode) => {
    const held = mode === 'upgraded' || mode === 'unversioned' || mode === 'failed';
    const [customer] = await db.insert(customers).values({ displayName: 'Example business' }).returning();
    const customerId = customer!.id;
    const actor = await createUser({ email: 'staff@protech.test', role: 'admin' });
    async function auth(scopes: string[]) {
      const token = 'ptos_' + crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
      await db.insert(apiTokens).values({
        name: 'Assistant',
        tokenHash: sha256(token),
        tokenPrefix: token.slice(0, 12),
        userId: actor.id,
        scopes,
      });
      return token;
    }
    const token = await auth(['missioncontrol:write', 'crm:read', 'proposals:write']);
    const sealed = seal('sk-fixture');
    await db.insert(consultationSecrets).values({ key: 'openai_sales_key', sealed, hash: sha256(sealed) });
    await db
      .insert(engineeringSettings)
      .values({ environment: environment(), enabled: true, monthlyLimit: 1, auto: true });
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    const { ctx, tenantId } = await os();
    const { quoteId } = await newProposalForCustomer(db, DRAFTER_PRINCIPAL, { customerId, name: 'Studio' });
    const q = (await getQuote(ctx.db, tenantId, quoteId))!;
    await executeMutation(ctx, systemPrincipal(tenantId, 'Fixture'), {
      command: {
        type: 'quote.save',
        quoteId,
        patch: {
          lines: [
            ...q.lines,
            {
              id: 'a',
              name: 'Console',
              sku: 'CNS',
              quantity: 2,
              location: 'Studio',
              priceCents: 50000,
              costCents: 20000,
              laborHours: 1,
            },
          ],
        },
      },
      revision: Number((await getTenant(ctx.db, tenantId)).revision),
    });
    const original = await getQuote(ctx.db, tenantId, quoteId);
    const meetingId = 'studio-demo',
      actionItems = ['Add a console', 'Confirm wood finish', 'Send proposal'];
    const [note] = await db
      .insert(meetingNotes)
      .values({
        customerId,
        meetingId,
        actionItems: mode === 'new' ? actionItems : [...actionItems, 'Arrange samples'],
        title: 'Quote review',
        status: 'filed',
        occurredAt: new Date(),
      })
      .returning();
    const reminders = await db
      .insert(inboxItems)
      .values(
        actionItems.map((title) => ({
          customerId,
          title,
          source: 'fireflies',
          type: 'action_item',
          createdByKind: 'system',
          dedupeKey:
            'fireflies:' +
            meetingId +
            ':' +
            createHash('sha256').update(title.toLowerCase()).digest('hex').slice(0, 16),
        })),
      )
      .returning();
    await db.insert(inboxItems).values({
      customerId,
      title: 'Payment',
      source: 'billing',
      type: 'payment_run',
      dedupeKey: 'billing:x',
      createdByKind: 'system',
    });
    const sentences = [
      'We have two consoles. I will add one more console in the Studio.',
      'I will confirm the wood finish.',
      'Send the final proposal.',
    ].map((text, i) => ({ text, speaker_name: i === 1 ? 'Client' : 'Rep', start_time: i }));
    const findings = ['add', 'waiting', 'review'].map((kind, i) => ({
      kind,
      actionIds: [i + 1],
      summary: actionItems[i],
      firstLine: i + 1,
      lastLine: i + 1,
      item: i ? null : 'Console',
      quantity: i ? null : 1,
      existing: i ? null : 2,
      location: i ? null : 'Studio',
    }));
    const fetch = vi.fn(async (url: string) => {
      if (url === 'https://api.fireflies.ai/graphql')
        return Response.json({ data: { transcript: { id: meetingId, sentences } } });
      if (url === 'https://api.openai.com/v1/responses')
        return Response.json({
          status: 'completed',
          usage: { input_tokens: 130, output_tokens: 107 },
          output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ findings }) }] }],
        });
      throw Error('forbidden external call');
    });
    vi.stubGlobal('fetch', fetch);
    const run = (t: string, recheck = false) =>
      request(app)
        .post('/api/agent/tools/inbox_process_meeting')
        .set('Authorization', 'Bearer ' + t)
        .send({ id: reminders[0]!.id, confirmPrivateOnly: true, recheck });
    if (mode !== 'new') {
      await db.insert(inboxItems).values({
        customerId,
        title: 'Arrange samples',
        createdByKind: 'system',
        source: 'fireflies',
        type: 'action_item',
        status: 'answered',
        answer: 'Done',
        answeredByLabel: 'Human',
        dedupeKey:
          'fireflies:' +
          meetingId +
          ':' +
          createHash('sha256').update('arrange samples').digest('hex').slice(0, 16),
      });
      if (mode === 'resumed' || held) {
        await db
          .update(inboxItems)
          .set({ status: 'expired', answeredByLabel: 'Meeting consolidation' })
          .where(
            inArray(
              inboxItems.id,
              reminders.map((x) => x.id),
            ),
          );
        const k = 'meeting-flow:' + note!.id;
        const common = { source: 'meeting-flow', createdByKind: 'system', customerId, title: 'Review' };
        await db.insert(inboxItems).values([
          { ...common, type: 'decision', dedupeKey: k + ':decision' },
          {
            ...common,
            type: 'action_item',
            status: 'answered',
            dedupeKey: k,
            data: {
              meetingId,
              phase: 'finished',
              ...(held
                ? {
                    ...(mode === 'upgraded' ? { processor: 2 } : mode === 'failed' ? { processor: 3 } : {}),
                    result: {
                      phase: mode === 'failed' ? 'needs_review' : 'finished',
                      revision: { review: ['Old hold'] },
                    },
                  }
                : { result: { phase: 'finished' } }),
            },
          },
        ]);
      }
    }
    const denied = await run(await auth(['missioncontrol:write']));
    expect([403, 404]).toContain(denied.status);
    if (held) {
      expect((await run(token)).body.result.revision.review).toEqual(['Old hold']);
      expect(fetch).not.toHaveBeenCalled();
    }
    if (mode === 'preserve') {
      const stub = vi
        .spyOn(revisions, 'prepareMeetingRevision')
        .mockRejectedValueOnce(new Error('internal database detail'));
      try {
        const response = (await run(token)).body.result;
        expect(response.phase).toBe('needs_review');
        expect(response.review.join(' ')).toContain('Not applied');
        expect(response.waiting).toHaveLength(1);
        expect(JSON.stringify(response)).not.toContain('internal database detail');
        expect(await listQuotes(ctx.db, tenantId)).toHaveLength(1);
      } finally {
        stub.mockRestore();
      }
      return;
    }
    const result = await run(token, held);
    expect(result.status, result.text).toBe(200);
    const r = result.body.result;
    expect(r.revision?.draftId, result.text).toBeTruthy();
    expect(r.consolidated).toBe(3);
    expect((await run(token, true)).body.result).toEqual(r);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await getQuote(ctx.db, tenantId, quoteId)).toEqual(original);
    const draft = await getQuote(ctx.db, tenantId, r.revision.draftId);
    expect(draft?.lines.find((l) => l.sku === 'CNS')?.quantity).toBe(3);
    expect(draft?.status).toBe('open');
    expect(await listQuotes(ctx.db, tenantId)).toHaveLength(2);
    expect((await listInbox(db, { lane: 'waiting' })).items).toHaveLength(1);
    expect((await listInbox(db, { lane: 'activity' })).items).toHaveLength(mode === 'new' ? 1 : 2);
    const list = await listInbox(db);
    expect(list.open).toBe(2);
    const decision = list.items.find((i) => i.meeting)!;
    const agent = await loggedIn('staff@protech.test');
    await agent
      .post('/api/inbox/' + decision.id + '/answer')
      .send({ answer: 'Done' })
      .expect(403);
    await agent
      .post('/api/inbox/' + decision.id + '/answer')
      .send({ answer: 'Reviewed' })
      .expect(200);
    expect((await listInbox(db)).items.map((i) => i.title)).toEqual(['Payment']);
  },
);
it('keeps a team meeting unlinked, groups unknowns and routes staff commitments with no model usage', async () => {
  await createUser({ role: 'project_manager', name: 'Alex Example', email: 'pm@protech.test' });
  const [n] = await db
    .insert(meetingNotes)
    .values({
      meetingId: 'team',
      title: 'Review',
      actionItems: ['Arrange van', 'Alex Example: Check parts'],
      status: 'review',
      occurredAt: new Date(),
    })
    .returning();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await queueMeeting(db, n!)).toBe(true);
  expect(await queueMeeting(db, n!)).toBe(false);
  expect((await runMeetingQueue(db)).processed).toBe(1);
  expect((await runMeetingQueue(db)).processed).toBe(0);
  expect((await listInbox(db)).open).toBe(1);
  expect((await listInbox(db, { lane: 'waiting' })).items).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
});
