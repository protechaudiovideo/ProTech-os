import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { auditLog, customers, inquiryFeeds, leads, salesInquiries, serviceTickets } from '@shared/schema';
import { users as mailboxes } from '@shared/schema/protrack';
import { parseMail, type Mail } from '../../server/crm/inquiries/mail-parser';
import { resetEnvCache } from '../../server/env';
import { runJob } from '../../server/platform/jobs';
import { sealToken, setGoogleFetch } from '../../server/protrack/gmail';
import { BUSINESS_MAILBOX } from '../../server/purchasing/ledger-mail';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const api = '/api/crm/inquiries';
const label = 'Sales requests';
const labelId = 'Label_sales';
const sender = 'dispatch@platform.test';
const subject = "You've received a Ring installation inquiry";
const referrals = [
  { id: 'email1', name: 'Casey Lake', email: 'lake@fixture.test', phone: '2675550101' },
  { id: 'email2', name: 'Sam Vale', email: 'vale@fixture.test', phone: '2675550102' },
];
function mail(id: string, body: string, title = subject, mimeType = 'text/plain'): Mail {
  return {
    id,
    internalDate: String(Date.now()),
    labelIds: [labelId],
    payload: {
      mimeType,
      headers: [
        { name: 'From', value: 'Installation Desk <' + sender + '>' },
        { name: 'To', value: BUSINESS_MAILBOX },
        { name: 'Subject', value: title },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=platform.test' },
      ],
      body: { data: Buffer.from(body).toString('base64url') },
    },
  };
}

afterEach(() => {
  setGoogleFetch(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('recognizes structured referrals in plain and HTML mail without promoting any contact information', () => {
  const body = '<h2>Customer details</h2><p>Name: Casey Lake</p><p>E-mail: lake@fixture.test</p>';
  const html = mail('html', body, 'Installation request', 'text/html');
  const mixed = mail('mixed', 'See the web version.', 'Installation request');
  mixed.payload = {
    headers: mixed.payload.headers,
    mimeType: 'multipart/alternative',
    parts: [{ mimeType: 'text/plain', body: mixed.payload.body }, html.payload],
  };
  for (const message of [
    mail('flat', 'Customer details: Name: Casey Zip code: 19003 E-mail: lake@fixture.test Phone: 2675550101', 'Install'),
    mail('notice', 'Name: Casey\nEmail: lake@fixture.test\nPhone: 2675550101'),
    mail('lead', 'Name: Casey\nEmail: lake@fixture.test', 'New lead from a local marketplace'),
    mail('client', 'Client email: lake@fixture.test', 'Introduction'),
    html,
    mixed,
  ]) {
    const result = parseMail(message, 'email', labelId)!;
    expect(result.hold).toContain('Check first');
    expect(result.input.facts).toEqual({});
    expect(parseMail(message, 'email', 'other-label')).toBeNull();
  }
});

it('keeps ordinary mail with signatures, mentions of a referral or quoted notices on the direct path', () => {
  const body = [
    'Have you received my request for a Ring installation? I got a referral from a neighbor.',
    'What is the new lead time?',
    'Email: dispatch@platform.test',
    'Phone: 2675550100',
    'On Monday, someone wrote:',
    'Customer details: Name: Casey Email: lake@fixture.test',
  ].join('\n');
  const message = mail('direct', body, 'New lead time for an installation');
  message.payload.headers!.push({ name: 'Reply-To', value: 'other@fixture.test' });
  const result = parseMail(message, 'email', labelId)!;
  expect(result.hold).toBeUndefined();
  expect(result.input.facts.email).toBe(sender);
  expect(result.input.facts.message).not.toContain('lake@fixture.test');
  message.payload.headers!.push({ name: 'Auto-Submitted', value: 'auto-generated' });
  expect(parseMail(message, 'email', labelId)?.hold).toContain('automatic reply');
});

it('holds two referrals from one sender separately for a person to verify before filing', async () => {
  await resetDb();
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 31).toString('base64'));
  resetEnvCache();
  const owner = await createUser({ email: 'admin@fixture.test', role: 'admin' });
  const admin = await loggedIn(owner.email);
  await db.insert(mailboxes).values({
    coreUserId: owner.id,
    gmailEmail: BUSINESS_MAILBOX,
    gmailAccessToken: sealToken('synthetic'),
    gmailRefreshToken: sealToken('synthetic-refresh'),
    emailScanEnabled: true,
    emailScanInterval: 'manual',
  });
  const messages = new Map<string, Mail>();
  let lists = 0;
  let fetched = 0;
  setGoogleFetch(async (url, init) => {
    const u = new URL(url);
    if (init.method !== 'GET') throw new Error('No provider changes.');
    if (u.pathname.endsWith('/profile')) return Response.json({ emailAddress: BUSINESS_MAILBOX });
    if (u.pathname.endsWith('/labels')) return Response.json({ labels: [{ type: 'user', name: label, id: labelId }] });
    if (u.pathname.endsWith('/messages') && u.searchParams.get('labelIds') === labelId) {
      lists++;
      return Response.json({ messages: [{ id: 'email1' }, { id: 'email2' }, { id: 'email1' }] });
    }
    const message = messages.get(u.pathname.split('/').at(-1)!);
    if (!message) throw new Error('Unexpected mail request.');
    fetched++;
    return Response.json(message);
  });

  await admin.post(api + '/configure').send({ channel: 'email', label, enabled: true }).expect(200);
  for (const { id, name, email, phone } of referrals) {
    const block = [
      subject, 'Customer details:', 'Name: ' + name, 'Zip code: 19003', 'E-mail: ' + email, 'Phone: ' + phone,
    ];
    messages.set(id, mail(id, block.join('\n')));
  }
  const preview = (await admin.post(api + '/preview').send({ channel: 'email', label }).expect(200)).body;
  expect(preview.items).toHaveLength(2);
  for (const item of preview.items) expect(item.outcome).toContain('Check first');
  expect(JSON.stringify(preview)).not.toContain('@');
  expect(await db.select().from(salesInquiries)).toHaveLength(0);
  expect((await runJob(db, 'protrack-email-checks')).status).toBe('ok');
  const rows = await db.select().from(salesInquiries);
  expect(rows).toHaveLength(2);
  expect(rows.map(({ state, customerId, leadId }) => ({ state, customerId, leadId }))).toEqual([
    { state: 'review', customerId: null, leadId: null },
    { state: 'review', customerId: null, leadId: null },
  ]);
  expect(await db.select().from(customers)).toHaveLength(0);
  expect(await db.select().from(leads)).toHaveLength(0);
  expect(await db.select().from(serviceTickets)).toHaveLength(0);
  const read = await (await botTokens()).mint(['crm:read']);
  const tool = (name: string, args: object) =>
    request(app)
      .post('/api/agent/tools/crm_' + name)
      .set('Authorization', 'Bearer ' + read)
      .send(args);
  const pending = (await tool('get_inquiry', { inquiryId: rows[0].id }).expect(200)).body.result;
  expect(pending).toMatchObject({ state: 'review', candidates: [], reason: expect.stringContaining('Check first') });
  expect(pending.facts).toEqual({});
  await tool('review_inquiry', { inquiryId: pending.id, version: pending.version, decision: 'new_lead' }).expect(403);
  for (const { id, name, email } of referrals) {
    const row = rows.find((r) => r.sourceId === id)!;
    expect(row.origin).toBe('gmail');
    expect(row.facts).toEqual({});
    expect(row.reason).toContain('Gmail');
    const path = api + '/' + row.id;
    const initial = (await admin.get(path).expect(200)).body;
    expect(initial.originalUrl).toContain(id);
    await admin.post(path + '/review').send({ version: initial.version, decision: 'new_lead' }).expect(400);
    // A person verifies the new prospect first, then attaches the original.
    const lead = (
      await admin
        .post('/api/crm/leads')
        .send({ title: 'Verified installation', newCustomer: { displayName: name, email } })
        .expect(201)
    ).body;
    const detail = (await admin.get(path).query({ customerId: lead.customerId }).expect(200)).body;
    const choice = { version: detail.version, decision: 'attach', customerId: lead.customerId, leadId: lead.id };
    const filed = (await admin.post(path + '/review').send(choice).expect(200)).body;
    expect(filed).toMatchObject({ state: 'lead', customerId: lead.customerId, leadId: lead.id });
    await admin.post(path + '/review').send(choice).expect(409);
  }
  await db.update(inquiryFeeds).set({ lastSuccessAt: new Date(Date.now() - 3600_000) });
  expect((await runJob(db, 'protrack-email-checks')).status).toBe('ok');
  expect(lists).toBe(3); // Private preview, collection and retry.
  expect(fetched).toBe(4); // The retry skips the two known message IDs.
  const filed = await db.select().from(salesInquiries);
  expect(filed).toHaveLength(2);
  expect(new Set(filed.map((r) => r.leadId)).size).toBe(2);
  expect(await db.select().from(leads)).toHaveLength(2);
  expect((await db.select().from(customers)).map((c) => c.email).sort()).toEqual(referrals.map((r) => r.email));
  const events = await db.select().from(auditLog);
  expect(events.filter((e) => e.action === 'inquiry.reviewed')).toHaveLength(2);
  expect(JSON.stringify(events)).not.toContain(sender);
});
