import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { sql } from 'drizzle-orm';
import { auditLog, customers, engineeringInquiries, engineeringReviews, engineeringSettings } from '@shared/schema';
import { users as mailboxes } from '@shared/schema/protrack';
import { catalogPart } from '../../server/engineering/research';
import { inquiryTick } from '../../server/engineering/inquiries';
import { environment } from '../../server/engineering/settings';
import { resetEnvCache } from '../../server/env';
import { setEmailSender, type EmailSender } from '../../server/platform/email';
import { sealToken, setGoogleFetch } from '../../server/protrack/gmail';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const base = '/api/proposals/os/engineering';
const inquiries = base + '/inquiries';
const send = vi.fn<EmailSender['send']>();
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  resetEnvCache();
  setProposalsContext(undefined);
  setEmailSender({
    send: send.mockReset().mockResolvedValue({ ok: true, status: 200, id: 'provider' }),
    status: vi.fn(),
  });
  setGoogleFetch(async () => {
    throw new Error('Unexpected Google request');
  });
  await resetDb();
});
afterEach(() => {
  setGoogleFetch(null);
  setEmailSender(undefined);
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture() {
  const owner = await createUser({ email: 'owner@example.test', role: 'admin' });
  const actor = await loggedIn(owner.email);
  await db.insert(engineeringSettings).values({ environment: environment(), approverId: owner.id });
  const [customer] = await db.insert(customers).values({ displayName: 'Private Customer' }).returning();
  const {
    body: { quoteId },
  } = await actor
    .post('/api/proposals/os/proposals')
    .send({ customerId: customer.id, name: 'Private Theater' })
    .expect(201);
  const workspace = (await actor.get('/api/proposals/workspace').expect(200)).body;
  const line = {
    id: 'screen',
    name: 'TV',
    manufacturer: 'Sony',
    model: 'XR75',
    quantity: 1,
    location: 'Secret Den',
    priceCents: 80000,
    costCents: 50000,
  };
  await actor
    .post('/api/proposals/workspace')
    .send({
      revision: workspace.revision,
      command: { type: 'quote.save', quoteId, patch: { lines: [line], scope: 'Wall mount the TV. PIN 1234.' } },
    })
    .expect(200);
  await db.execute(sql`insert into proposals.products (id,tenant_id,name,sku,sku_norm,manufacturer,manufacturer_norm,model,
    supplier,pricing_status,search_text,created_at,updated_at) values
    ('screen-product','protech','TV','XR75','xr75','Sony','sony','XR75','Shop','verified','tv','2026-01-01','2026-01-01')`);
  await db.execute(sql`update proposals.quotes set content=jsonb_set(content::jsonb,'{lines,0,productId}',
    to_jsonb('screen-product'::text))::text,rev=rev+1 where id=${quoteId}`);
  const path = base + '/quotes/' + quoteId;
  const { body: review } = await actor
    .post(path)
    .send({ revision: (await actor.get(path)).body.revision, answers: {}, notes: 'Private', research: false })
    .expect(200);
  const findingId = review.result.findings.find((f: { title: string }) => f.title === 'Pair each TV with its mount').id;
  const input = { quoteId, findingId, revision: review.revision, to: 'service@brand.test' };
  const { body: thread } = await actor
    .post(inquiries + '/draft')
    .send(input)
    .expect(200);
  const ref = { id: thread.id, version: thread.version };
  const approval = { ...ref, action: 'approve-send', watch: false };
  return { actor, owner, input, thread, approval, ref };
}

it('sends only one owner-approved fixed message, isolates approvals and keeps follow-ups separate', async () => {
  const { actor, input, thread, approval, ref } = await fixture();
  const other = await createUser({ email: 'other@example.test', role: 'admin' });
  const outsider = await loggedIn(other.email);
  expect((await outsider.get(inquiries)).body).toEqual({ owner: false, threads: [] });
  await outsider
    .post(inquiries + '/action')
    .send(approval)
    .expect(403);
  await actor
    .post(inquiries + '/draft')
    .send(input)
    .expect(409);
  await actor
    .post(inquiries + '/action')
    .send({ ...approval, body: 'Private' })
    .expect(400);
  await actor
    .post(inquiries + '/draft')
    .send({ ...input, to: 'fake@brand.test\nBCC: customer@private.test' })
    .expect(400);
  expect(thread.draft.topic).toBe('mount');
  expect(send).not.toHaveBeenCalled();
  const attempts = await Promise.all([1, 2].map(() => actor.post(inquiries + '/action').send(approval)));
  expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].text).toContain('Sony XR75');
  expect(send.mock.calls[0][0].text + send.mock.calls[0][0].html).not.toMatch(/Private|Secret|80000|50000|PIN|1234/);
  const sent = attempts.find((r) => r.status === 200)!.body;
  expect(Date.parse(sent.dueAt)).toBeGreaterThan(Date.now());
  const previous = { ...ref, version: sent.version };
  await actor
    .post(inquiries + '/draft')
    .send({ ...input, to: 'another@brand.test', previous })
    .expect(400);
  const { body: follow } = await actor
    .post(inquiries + '/draft')
    .send({ ...input, previous })
    .expect(200);
  expect(follow.draft.followup).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  await actor
    .post(inquiries + '/action')
    .send(approval)
    .expect(409);
  await actor
    .post(inquiries + '/action')
    .send({ ...approval, version: follow.version })
    .expect(200);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][1]).not.toEqual(send.mock.calls[1][1]);
  expect((await db.select().from(auditLog)).filter((a) => a.action === 'engineering.inquiry.approved')).toHaveLength(2);
});
it('rejects stale design approval, but accepts manual evidence without sending or verifying the finding', async () => {
  const { actor, input, approval, ref } = await fixture();
  await db.execute(sql`update proposals.quotes set rev=rev+1 where id=${input.quoteId}`);
  await actor
    .post(inquiries + '/action')
    .send(approval)
    .expect(409);
  const data = {
    ...ref,
    action: 'attach',
    kind: 'document',
    date: '2025-01-01',
    from: 'Support',
    models: 'XR75',
    excerpt: 'See installation guide page 5.',
  };
  await actor
    .post(inquiries + '/action')
    .send({ ...data, url: 'javascript:alert(1)' })
    .expect(400);
  const { body: entry } = await actor
    .post(inquiries + '/action')
    .send({ ...data, url: 'https://brand.test/manual.pdf' })
    .expect(200);
  expect(entry.events[0]).toMatchObject({ models: 'XR75', excerpt: data.excerpt });
  expect(
    (await db.select().from(engineeringReviews))[0].result.findings.find((f) => f.id === input.findingId)?.status,
  ).toBe('needs_information');
  expect(send).not.toHaveBeenCalled();
});
it('blocks held destinations, handles ambiguous delivery and never retries automatically', async () => {
  const { actor, approval, ref, input } = await fixture();
  setEmailSender(undefined);
  await actor
    .post(inquiries + '/action')
    .send(approval)
    .expect(409);
  setEmailSender({ send: send.mockRejectedValue(new Error('offline')), status: vi.fn() });
  const { body: row } = await actor
    .post(inquiries + '/action')
    .send(approval)
    .expect(200);
  expect(row.state).toBe('uncertain');
  await actor
    .post(inquiries + '/draft')
    .send({ ...input, previous: { ...ref, version: row.version } })
    .expect(409);
  await inquiryTick(db);
  expect(send).toHaveBeenCalledTimes(1);
});
it.each([
  { ok: true, status: 200 },
  { ok: true, status: 202, id: '   ' },
  { ok: false, status: 422, id: 'contradictory-receipt' },
])('holds a conflicting or missing supplier receipt ($status) without a reminder, follow-up or retry', async (result) => {
  const { actor, approval, input, ref } = await fixture();
  send.mockResolvedValueOnce(result);
  const { body: row } = await actor
    .post(inquiries + '/action')
    .send({ ...approval, watch: true })
    .expect(200);
  expect(row).toMatchObject({
    state: 'uncertain',
    dueAt: null,
    watching: false,
    events: [{ kind: 'approved' }, { kind: 'uncertain' }],
  });
  expect(row.events[1].providerId).toBe(result.id?.trim() || undefined);
  const current = { ...ref, version: row.version };
  await actor.post(inquiries + '/action').send(approval).expect(409);
  await actor.post(inquiries + '/action').send({ ...approval, ...current }).expect(409);
  await actor.post(inquiries + '/draft').send({ ...input, previous: current }).expect(409);
  await inquiryTick(db);
  await inquiryTick(db);
  const [stored] = await db.select().from(engineeringInquiries);
  expect(stored).toMatchObject({ ...current, state: 'uncertain', pollAt: null, dueAt: null });
  expect(stored.events.map((event) => event.kind)).toEqual(['approved', 'uncertain']);
  const actions = (await db.select().from(auditLog)).filter((a) => a.entityId === ref.id).map((a) => a.action);
  expect(actions).toContain('engineering.inquiry.uncertain');
  expect(actions).not.toContain('engineering.inquiry.sent');
  expect(send).toHaveBeenCalledTimes(1);
});

it('distinguishes a definite refusal from an accepted supplier message and keeps receipt evidence owner-only', async () => {
  const { actor, owner, approval, input, ref } = await fixture();
  send.mockResolvedValueOnce({ ok: false, status: 422 }).mockResolvedValueOnce({
    ok: true, status: 202, id: '  supplier-provider-id  ',
  });
  const { body: refused } = await actor.post(inquiries + '/action').send(approval).expect(200);
  expect(refused).toMatchObject({ state: 'failed', dueAt: null, watching: false });
  const { body: draft } = await actor.post(inquiries + '/draft')
    .send({ ...input, previous: { ...ref, version: refused.version } }).expect(200);
  expect(send).toHaveBeenCalledTimes(1);
  const { body: accepted } = await actor.post(inquiries + '/action')
    .send({ ...approval, version: draft.version }).expect(200);
  expect(accepted.state).toBe('sent');
  expect(accepted.events.at(-1)).toMatchObject({ kind: 'sent', providerId: 'supplier-provider-id' });
  expect(Date.parse(accepted.dueAt)).toBeGreaterThan(Date.now());
  const { body: { token } } = await actor.post('/api/admin/tokens')
    .send({ name: 'Private supplier check', scopes: ['proposals:write'], userId: owner.id }).expect(201);
  const auth = 'Bearer ' + token;
  await request(app).get(inquiries).set('Authorization', auth).expect(403);
  await request(app).post(inquiries + '/action').set('Authorization', auth).send(approval).expect(403);
  const review = await request(app).post('/api/agent/tools/proposals_design_review')
    .set('Authorization', auth).send({ quoteId: input.quoteId }).expect(200);
  expect(JSON.stringify(review.body.result)).not.toMatch(/supplier-provider-id|service@brand.test/);
  expect(send).toHaveBeenCalledTimes(2);
});

it('matches the sender, authentication, date and thread, deduplicates notifications and keeps replies advisory', async () => {
  const { actor, owner, thread, approval } = await fixture();
  await db
    .insert(mailboxes)
    .values({ coreUserId: owner.id, gmailEmail: thread.draft.replyTo, gmailAccessToken: sealToken('fake') });
  await actor
    .post(inquiries + '/action')
    .send({ ...approval, watch: true })
    .expect(200);
  const ids = ['unverified', 'wrong', 'old', 'badSubject', 'valid', 'valid'];
  setGoogleFetch(async (url) => {
    const id = url.split('?')[0].split('/').at(-1);
    if (id === 'messages') return Response.json({ messages: ids.map((id) => ({ id })) });
    return Response.json({
      id,
      internalDate: String(id === 'old' ? 0 : Date.now()),
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: id === 'wrong' ? 'sales@brand.test' : thread.draft.to },
          { name: 'Subject', value: id === 'badSubject' ? 'Re: another question' : 'Re: ' + thread.draft.subject },
          {
            name: 'Authentication-Results',
            value: 'mx.google.com; dmarc=' + (id === 'unverified' ? 'fail' : 'pass') + ' header.from=brand.test',
          },
        ],
        body: { data: Buffer.from('This applies to a different display.\n> quoted text').toString('base64url') },
      },
    });
  });
  await Promise.all([inquiryTick(db), inquiryTick(db)]);
  await inquiryTick(db);
  const rows = await db.select().from(engineeringInquiries);
  expect(rows).toHaveLength(1);
  const row = rows[0];
  expect(row.state).toBe('reply');
  expect(row.events.filter((e) => e.kind === 'reply')).toMatchObject([
    { mailId: 'valid', excerpt: 'This applies to a different display.' },
  ]);
  expect(send).toHaveBeenCalledTimes(1);
});
it('routes missing responses to the Inbox once and retires the reminder after the owner chooses testing', async () => {
  const { actor, approval, input } = await fixture();
  const { body: sent } = await actor
    .post(inquiries + '/action')
    .send(approval)
    .expect(200);
  await db.update(engineeringInquiries).set({ dueAt: new Date(0) });
  await inquiryTick(db);
  await inquiryTick(db);
  const reminders = () =>
    db.execute(sql`select status from core.inbox_items where dedupe_key like 'engineering.supplier:%'`);
  expect((await reminders()).rows).toEqual([{ status: 'open' }]);
  await actor
    .post(inquiries + '/action')
    .send({ id: sent.id, version: sent.version, action: 'close', reason: 'testing' })
    .expect(200);
  await inquiryTick(db);
  expect((await reminders()).rows).toEqual([{ status: 'expired' }]);
  expect((await actor.get(inquiries).expect(200)).body.threads).toHaveLength(0);
  expect((await actor.get(inquiries + '?quoteId=' + input.quoteId).expect(200)).body.threads[0].state).toBe('closed');
  expect(send).toHaveBeenCalledTimes(1);
});

it('allows Episode Link and Lynk only for public catalog parts', () => {
  const line = {
    productId: 'part',
    id: 'speaker',
    name: 'Customer audio',
    manufacturer: 'Episode',
    sku: '',
    location: 'Private room',
    system: 'AV',
    category: '',
    quantity: 1,
    description: '',
    selected: true,
    optional: false,
    optionGroup: '',
    manualIds: [],
  };
  for (const model of ['Link', 'Lynk', 'Episode Lynk']) {
    expect(catalogPart({ ...line, model })).toEqual({ brand: 'Episode', model });
    expect(catalogPart({ ...line, model, productId: null })).toBeUndefined();
  }
  expect(catalogPart({ ...line, model: 'Lynk PIN 1221' })).toBeUndefined();
  expect(catalogPart({ ...line, manufacturer: 'Sony', model: 'Lynk' })).toBeUndefined();
});
