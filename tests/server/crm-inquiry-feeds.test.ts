import { listTools, botTokens } from './projects/bot-tools';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import {
  auditLog,
  calendarBookings,
  customers,
  inquiryFeeds as feeds,
  leads,
  salesInquiries,
  serviceTickets,
  timelineEvents,
} from '@shared/schema';
import { users as mailboxes } from '@shared/schema/protrack';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { resetEnvCache } from '../../server/env';
import { sealToken, setGoogleFetch } from '../../server/protrack/gmail';
import { BUSINESS_MAILBOX } from '../../server/purchasing/ledger-mail';
import { scanInquiryMail } from '../../server/crm/inquiries/mail';
import { parseMail, type Mail, wixSender } from '../../server/crm/inquiries/mail-parser';
import { runJob } from '../../server/platform/jobs';

const api = '/api/crm/inquiries',
  secret = 'fake-inquiry-fixture-webhook-secret';
const mobile = '2675550100',
  line = '6105550123',
  email = 'reed@fixture.test';
const subject = 'Request a Consultation (Contact Us) got a new submission';
const formBody = [
  'A site visitor just submitted your form Consultation Request',
  'Submission summary:',
  'First Name : Jordan',
  'Last Name : Reed',
  'Email : ' + email,
  'Phone : +1 (267) 555-0100',
  'Zip Code : 19003',
  'How did you hear about us? : Builder',
  'Tell us about your project : Whole-home lighting.',
  'Please call me.',
  'https://www.wix.com/dashboard/private',
].join('\n\n');
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
function message(id: string, wix = true, stamp = Date.now()): Mail {
  const payload = wix ? formBody : 'I am following up about my lighting consultation.';
  const domain = wix ? 'wix-forms.com' : 'fixture.test';
  return {
    id,
    internalDate: String(stamp),
    labelIds: ['INBOX', 'Label_sales'],
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: wix ? 'Forms <' + wixSender + '>' : 'Jordan Reed <' + email + '>' },
        { name: 'To', value: BUSINESS_MAILBOX },
        { name: 'Subject', value: wix ? subject : 'Request a consultation' },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass (p=NONE) header.from=' + domain },
      ],
      parts: [
        { mimeType: 'text/plain', body: { data: Buffer.from(payload).toString('base64url') } },
        {
          filename: 'no.txt',
          mimeType: 'text/plain',
          body: { data: Buffer.from('private attachment').toString('base64url') },
        },
      ],
    },
  };
}
const post = (event: object) =>
  request(app)
    .post('/api/webhooks/justcall/' + secret)
    .send(event);
const scan = () => scanInquiryMail(db, Date.now() + 10_000);

beforeEach(async () => {
  process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 17).toString('base64');
  process.env.JUSTCALL_WEBHOOK_SECRET = secret;
  resetEnvCache();
  await resetDb();
  setGoogleFetch(async () => {
    throw new Error('Unexpected provider request');
  });
});
afterEach(() => {
  setGoogleFetch(null);
  delete process.env.DATA_ENCRYPTION_KEY;
  delete process.env.JUSTCALL_WEBHOOK_SECRET;
  resetEnvCache();
});

async function fixture() {
  const owner = await createUser({ email: 'owner@fixture.test', role: 'admin' });
  const admin = await loggedIn(owner.email);
  const [box] = await db
    .insert(mailboxes)
    .values({
      coreUserId: owner.id,
      gmailEmail: BUSINESS_MAILBOX,
      emailScanEnabled: true,
      gmailAccessToken: sealToken('synthetic'),
      gmailRefreshToken: sealToken('synthetic-refresh'),
      emailScanInterval: 'manual',
    })
    .returning();
  const requests: URL[] = [];
  const records = new Map<string, Mail>();
  const fake = { profile: BUSINESS_MAILBOX, fail: false, repeat: false };
  setGoogleFetch(async (url, init) => {
    const u = new URL(url);
    requests.push(u);
    if (init.method !== 'GET') throw new Error('Unexpected provider change.');
    if (u.pathname.endsWith('/profile')) return json({ emailAddress: fake.profile });
    if (u.pathname.endsWith('/labels'))
      return json({
        labels: [
          { id: 'Label_sales', type: 'user', name: 'Sales requests' },
          { id: 'INBOX', name: 'INBOX', type: 'system' },
        ],
      });
    if (fake.fail) return new Response('private provider message', { status: 503 });
    if (u.pathname.endsWith('/messages')) {
      const sales = u.searchParams.get('labelIds') === 'Label_sales';
      const ids = [...records.keys()].filter((id) => (sales ? id.startsWith('email') : !id.startsWith('email')));
      const next = !!u.searchParams.get('pageToken');
      return json({
        messages: (next ? ids.slice(1) : ids.slice(0, 1)).map((id) => ({ id })),
        nextPageToken: fake.repeat || (!next && ids.length > 1) ? 'next' : undefined,
      });
    }
    const m = records.get(u.pathname.split('/').at(-1)!);
    if (m) return json(m);
    throw new Error('Unknown provider operation.');
  });
  const configure = (channel: string, label?: string, enabled = true) =>
    admin.post(api + '/configure').send({ channel, label, enabled });
  const report = async () => (await admin.get(api + '/status').expect(200)).body.sources;
  return { owner, admin, requests, records, fake, configure, report, box };
}

it('parses the known Wix variants, excludes links and attachments and withholds untrusted or malformed mail', () => {
  for (const name of [
    subject,
    'Consultation Request got a new submission',
    'Request a Consultatio 9 got a new submission',
    'Request a Consultatio got a new submission',
  ]) {
    const mail = message('m1');
    mail.payload.headers![2].value = name;
    const result = parseMail(mail, 'website', null);
    expect(result?.input.facts).toMatchObject({
      name: 'Jordan Reed',
      email,
      phone: '+1 (267) 555-0100',
      postalCode: '19003',
      referral: 'Builder',
      message: 'Whole-home lighting.\n\nPlease call me.',
    });
    expect(result?.hold).toBeUndefined();
    expect(parseMail(mail, 'email', 'Label_sales')).toBeNull();
  }
  for (const [index, value] of [
    [0, 'spoof@fixture.test'],
    [1, 'not-our-account@fixture.test'],
    [2, 'Forwarded form'],
    [3, 'mx.google.com; dmarc=fail header.from=wix-forms.com'],
  ] as const) {
    const mail = message('bad');
    mail.payload.headers![index].value = value;
    const held = parseMail(mail, 'website', null);
    expect(held?.hold).toBeTruthy();
    expect(held?.input.facts).toEqual({});
  }
  const quoted = message('quoted', false);
  quoted.payload.headers![0].value = '"Reed, Jordan" <' + email + '>';
  expect(parseMail(quoted, 'email', 'Label_sales')?.input.facts.name).toBe('Reed, Jordan');
  quoted.payload.headers![0].value = 'spoof@fixture.test, <' + email + '>';
  expect(parseMail(quoted, 'email', 'Label_sales')?.hold).toBeTruthy();
  const plans = message('drawings', false);
  plans.payload.parts![1].filename = 'Kitchen floor plans.pdf';
  expect(parseMail(plans, 'email', 'Label_sales')?.input.facts.plansAttached).toBe(true);
  expect(parseMail(message('plain', false), 'email', 'Label_sales')?.input.facts.plansAttached).toBeUndefined();
  const sensitive = message('unsafe');
  sensitive.payload.parts![0].body!.data = Buffer.from(
    formBody.replace('Please call me.', 'Passcode: 123456'),
  ).toString('base64url');
  expect(parseMail(sensitive, 'website', null)?.hold).toContain('Sensitive');
  expect(parseMail({ ...message('skip'), labelIds: ['SENT'] }, 'website', null)).toBeNull();
  expect(parseMail(message('direct', false), 'email', 'different')).toBeNull();
});

it('keeps collection off until consent and provides a private preview without changing CRM, provider or grant state', async () => {
  const { admin, requests, records, fake, configure, box } = await fixture();
  records.set('wix', message('wix'));
  await db.insert(calendarBookings).values({
    eventType: 'consultation',
    startsAt: new Date(Date.now() + 86_400_000),
    endsAt: new Date(Date.now() + 90_000_000),
    title: 'Private appointment',
    description: email,
    status: 'held',
  });
  await scan();
  await admin.get(api + '/status').expect(200);
  expect(requests).toHaveLength(0);
  const preview = (
    await admin
      .post(api + '/preview')
      .send({ channel: 'website' })
      .expect(200)
  ).body;
  expect(preview).toMatchObject({
    complete: true,
    items: [{ matched: false, originalUrl: 'https://mail.google.com/mail/u/0/#all/wix' }],
  });
  expect(JSON.stringify(preview)).not.toContain('Jordan');
  expect(preview.items[0].outcome).toContain('Check OS consultation hold');
  expect(JSON.stringify(preview)).not.toContain('Private appointment');
  expect(requests.find((u) => u.pathname.endsWith('/messages'))?.searchParams.get('q')).toContain('from:' + wixSender);
  expect(await db.select().from(mailboxes)).toEqual([box]);
  expect(await db.select().from(salesInquiries)).toHaveLength(0);
  expect(await db.select().from(feeds)).toHaveLength(0);
  expect(await db.select().from(customers)).toHaveLength(0);
  await configure('email', 'INBOX').expect(409);
  fake.profile = 'someone-else@fixture.test';
  await configure('website').expect(409);
  await createUser({ role: 'project_manager', email: 'pm@fixture.test' });
  const pm = await loggedIn('pm@fixture.test');
  await pm
    .post(api + '/preview')
    .send({ channel: 'website' })
    .expect(403);
  await pm
    .post(api + '/configure')
    .send({ channel: 'website', enabled: true })
    .expect(403);
});

it('bridges verified Wix, labelled sales mail, missed call and text into one lead through the real worker and webhooks', async () => {
  const { admin, requests, records, configure, report } = await fixture();
  records.set('old', message('old', true, Date.now() - 30_000));
  await configure('website').expect(200);
  await configure('email', 'Sales requests').expect(200);
  await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
  await configure('text', '').expect(400);
  await configure('text', line).expect(200);
  await configure('missed_call', line).expect(200);
  records.set('wix', message('wix'));
  records.set('email1', message('email1', false));
  expect((await runJob(db, 'protrack-email-checks')).status).toBe('ok');
  expect(requests.filter((u) => u.searchParams.has('pageToken'))).toHaveLength(1);
  expect(requests.some((u) => u.searchParams.get('labelIds') === 'Label_sales')).toBe(true);
  const started = new Date(Date.now() + 2000).toISOString();
  const common = { contact_number: mobile, justcall_number: '1' + line };
  const call = {
    type: 'call.missed',
    data: { ...common, call_sid: 'ca5', datetime: started, call_info: { direction: 'Incoming', type: 'Missed' } },
  };
  const text = {
    type: 'sms.received',
    data: {
      ...common,
      id: 'sm3',
      direction: 'Incoming',
      sms_date: started.slice(0, 10),
      sms_time: started.slice(11, 19),
      sms_info: { body: 'Call me this afternoon.' },
    },
  };
  await post(call).expect(200);
  await post(call).expect(200);
  const textResult = (await post(text)).body;
  expect(textResult.status).toBe('filed');
  expect((await post(text)).body.status).toBe('duplicate');
  const [lead] = await db.select().from(leads);
  expect(await db.select().from(leads)).toHaveLength(1);
  const rows = await db.select().from(salesInquiries);
  expect(rows.map((r) => r.channel).sort()).toEqual(['email', 'missed_call', 'text', 'website']);
  expect(rows.every((r) => r.leadId === lead.id)).toBe(true);
  expect((await report()).every((s: { status: string }) => s.status === 'connected')).toBe(true);
  const original = rows.find((r) => r.channel === 'website')!;
  expect((await admin.get(api + '/' + original.id)).body.related).toHaveLength(4);
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain('Whole-home lighting.');
  expect(await db.select().from(serviceTickets)).toHaveLength(0);
  const timeline = await db.select().from(timelineEvents);
  expect(timeline.filter((r) => r.kind === 'call')).toHaveLength(1);
  for (const data of [
    { direction: 'Outgoing' },
    { justcall_number: '16105550199' },
    { sms_info: { body: 'STOP' } },
    { is_deleted: true },
  ]) {
    expect((await post({ ...text, data: { ...text.data, id: 'other', ...data } })).body.status).toBe('ignored');
  }
  await configure('text', undefined, false).expect(200);
  expect((await post({ ...text, data: { ...text.data, id: 'after' } })).body.status).toBe('ignored');
  expect(await db.select().from(salesInquiries)).toHaveLength(4);
});

it('keeps partial checkpoints unadvanced, retries failures and flags stale or revoked sources', async () => {
  const { records, configure, fake, report } = await fixture();
  await configure('website').expect(200);
  records.set('wix', message('wix'));
  fake.repeat = true;
  await scan();
  expect((await db.select().from(feeds))[0].checkedThrough).toBeNull();
  expect((await report())[0].status).toBe('error');
  fake.repeat = false;
  fake.fail = true;
  await scan();
  expect(JSON.stringify(await report())).not.toContain('private provider');
  fake.fail = false;
  await scan();
  expect(await db.select().from(salesInquiries)).toHaveLength(1);
  expect((await report())[0].status).toBe('connected');
  await db
    .update(feeds)
    .set({ lastSuccessAt: new Date(Date.now() - 3600_000) })
    .where(eq(feeds.channel, 'website'));
  expect((await report())[0].status).toBe('stale');
  await db.update(mailboxes).set({ emailScanEnabled: false });
  expect((await report())[0].status).toBe('error');
  await configure('website', undefined, false);
  expect((await report())[0].status).toBe('off');
});

it('drops other lines, old events and disabled sources and enriches one original from a late voicemail', async () => {
  const { configure, report } = await fixture();
  await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
  const call = {
    type: 'call.missed',
    data: {
      contact_number: mobile,
      justcall_number: line,
      call_sid: 'before',
      datetime: new Date().toISOString(),
      call_info: { direction: 'Incoming' },
    },
  };
  await post(call).expect(200);
  await request(app).post('/api/webhooks/justcall/incorrect-secret-address-test').send(call).expect(403);
  await configure('missed_call', line);
  const now = new Date(Date.now() + 2000).toISOString();
  const deliver = (changes: object) => post({ ...call, data: { ...call.data, datetime: now, ...changes } });
  await deliver({ call_sid: 'old', datetime: new Date(Date.now() - 30 * 86400_000).toISOString() }).expect(200);
  await deliver({ call_sid: 'other', justcall_number: '6105550199' }).expect(200);
  await deliver({ call_sid: 'outbound', call_info: { direction: 'Outgoing' } }).expect(200);
  expect((await report())[2].status).toBe('waiting');
  await deliver({ call_sid: 'bad', datetime: 'invalid' }).expect(200);
  expect((await report())[2].status).toBe('error');
  expect(await db.select().from(salesInquiries)).toHaveLength(0);
  await deliver({ call_sid: 'accepted' }).expect(200);
  expect((await report())[2].status).toBe('connected');
  const voicemail = {
    type: 'call.voicemail',
    data: {
      ...call.data,
      call_sid: 'accepted',
      datetime: now,
      call_info: { direction: 'Incoming', voicemail_transcription: 'I would like a consultation.' },
    },
  };
  await post(voicemail).expect(200);
  await post(voicemail).expect(200);
  expect(await db.select().from(salesInquiries)).toMatchObject([
    { sourceId: 'accepted', state: 'lead', facts: { message: 'I would like a consultation.' } },
  ]);
  expect(await db.select().from(leads)).toHaveLength(1);
});

it('flags unreadable notifications and keeps them available to a reviewer without copying unverified content', async () => {
  const { admin, records, configure, report } = await fixture();
  await configure('website').expect(200);
  const bad = message('malformed');
  bad.payload.headers![3].value = 'mx.google.com; dmarc=fail header.from=wix-forms.com';
  records.set(bad.id, bad);
  await scan();
  expect((await report())[0]).toMatchObject({ status: 'error', lastReceivedAt: null });
  const rows = await db.select().from(salesInquiries);
  expect(rows).toMatchObject([{ state: 'review', facts: {}, sourceId: 'malformed' }]);
  expect(await db.select().from(customers)).toHaveLength(0);
  const detail = (await admin.get(api + '/' + rows[0].id)).body;
  expect(detail.originalUrl).toBe('https://mail.google.com/mail/u/0/#all/malformed');
  expect(JSON.stringify(detail)).not.toContain('Jordan');
  await admin
    .post(api + '/' + detail.id + '/review')
    .send({ version: detail.version, decision: 'not_inquiry', reason: 'Confirmed spoof' })
    .expect(200);
  expect((await report())[0].status).toBe('waiting');
});

it('reconciles a manual recovery entry with the matching verified provider delivery in either order without repeating a ticket', async () => {
  const { admin, records, configure, report } = await fixture();
  await configure('website').expect(200);
  await db.insert(customers).values({ displayName: 'Jordan Reed', phone: mobile, email });
  const mail = message('repair');
  mail.payload.parts![0].body!.data = Buffer.from(
    formBody.replace('Whole-home lighting.', 'The amplifier stopped working.'),
  ).toString('base64url');
  const { input } = parseMail(mail, 'website', null)!;
  const manual = { ...input, facts: { ...input.facts, phone: mobile, intent: 'service' } };
  const entered = (await admin.post(api).send(manual).expect(201)).body;
  expect(entered.state).toBe('service');
  expect((await report())[0].status).toBe('waiting');
  records.set(mail.id, mail);
  const preview = (
    await admin
      .post(api + '/preview')
      .send({ channel: 'website' })
      .expect(200)
  ).body;
  expect(preview.items[0]).toMatchObject({ matched: false, outcome: expect.stringContaining('staff entry') });
  await scan();
  expect((await report())[0].status).toBe('connected');
  expect(await db.select().from(salesInquiries)).toMatchObject([
    { origin: 'gmail', id: entered.id, ticketId: entered.ticketId },
  ]);
  expect((await admin.post(api).send(manual).expect(200)).body).toMatchObject({ id: entered.id, duplicate: true });
  await admin
    .post(api)
    .send({ ...manual, facts: { ...manual.facts, phone: '2675550122' } })
    .expect(409);
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
});

it('keeps conflicting manual and verified entries visible to review without filing a second lead', async () => {
  const { admin, records, configure } = await fixture();
  await configure('website').expect(200);
  const mail = message('unrelated');
  await admin
    .post(api)
    .send({
      channel: 'website',
      sourceId: mail.id,
      receivedAt: new Date().toISOString(),
      facts: { email: 'other@fixture.test' },
    })
    .expect(201);
  records.set(mail.id, mail);
  await scan();
  const rows = await db.select().from(salesInquiries);
  expect(rows).toHaveLength(2);
  expect(rows.find((r) => r.origin === 'gmail')).toMatchObject({ state: 'review', facts: { email } });
  expect(await db.select().from(leads)).toHaveLength(1);
});

it('files a late support voicemail with service even if the bare missed call first matched a recent lead', async () => {
  const { configure } = await fixture();
  await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
  await configure('missed_call', line).expect(200);
  const [client] = await db.insert(customers).values({ displayName: 'Known customer', phone: mobile }).returning();
  const [job] = await db.insert(leads).values({ customerId: client.id, title: 'Lighting' }).returning();
  const data = {
    contact_number: mobile,
    justcall_number: line,
    call_sid: 'support-voicemail',
    datetime: new Date().toISOString(),
    call_info: { direction: 'Incoming' },
  };
  await post({ type: 'call.missed', data }).expect(200);
  expect(await db.select().from(salesInquiries)).toMatchObject([{ state: 'lead', leadId: job.id }]);
  const voicemail = {
    type: 'call.voicemail',
    data: { ...data, call_info: { ...data.call_info, voicemail_transcription: 'The amplifier stopped working.' } },
  };
  await post(voicemail).expect(200);
  await post(voicemail).expect(200);
  expect(await db.select().from(salesInquiries)).toMatchObject([
    { state: 'service', leadId: null, customerId: client.id },
  ]);
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
  expect(await db.select().from(leads)).toMatchObject([{ id: job.id, status: 'open' }]);
});

it('keeps a second Wix job in review and groups a verified text fault with an earlier support form only', async () => {
  const { admin, records, configure } = await fixture();
  const [client] = await db.insert(customers).values({ displayName: 'Jordan Reed', phone: mobile, email }).returning();
  await configure('website').expect(200);
  await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
  await configure('text', line).expect(200);
  const issue = 'The TV is broken and the network keeps dropping.';
  for (const [id, scope] of [
    ['first', 'Lighting quote for 1 Example Road.'],
    ['other', 'Home theater quote for 2 Example Road.'],
    ['support', issue],
  ]) {
    const mail = message(id);
    mail.payload.parts![0].body!.data = Buffer.from(
      formBody.replace('Whole-home lighting.\n\nPlease call me.', scope),
    ).toString('base64url');
    records.set(id, mail);
  }
  await scan();
  const when = new Date(Date.now() + 2000).toISOString();
  await post({
    type: 'sms.received',
    data: {
      contact_number: mobile,
      justcall_number: line,
      id: 'support-repeated',
      direction: 'Incoming',
      sms_date: when.slice(0, 10),
      sms_time: when.slice(11, 19),
      sms_info: { body: issue },
    },
  }).expect(200);
  const rows = await db.select().from(salesInquiries);
  const bySource = (sourceId: string) => rows.find((row) => row.sourceId === sourceId)!;
  expect(bySource('first')).toMatchObject({ state: 'lead', customerId: client.id });
  expect(bySource('other')).toMatchObject({ state: 'review', leadId: null });
  expect(bySource('support')).toMatchObject({ state: 'service', customerId: client.id, leadId: null });
  expect(bySource('support-repeated').ticketId).toBe(bySource('support').ticketId);
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
  const queue = (await admin.get('/api/crm/calls').expect(200)).body;
  expect(queue.count).toBe(1);
  expect(queue.items[0].call.sources).toHaveLength(1);
});

it('limits future-only activation to authorized admin tokens and protects the cutoff on retries', async () => {
  const { owner, admin, requests } = await fixture();
  const mint = async (scope: string) =>
    (
      await admin
        .post('/api/admin/tokens')
        .send({ name: 'Intake test', userId: owner.id, scopes: [scope] })
        .expect(201)
    ).body.token;
  const write = await mint('crm:write'),
    read = await mint('crm:read');
  const pm = await (await botTokens()).mint(['crm:write']);
  const enable = 'crm_enable_inquiry_source',
    inspect = 'crm_inquiry_configuration';
  const names = async (token: string) => (await listTools(token)).map((t) => t.name);
  expect(await names(write)).toEqual(expect.arrayContaining([enable, inspect]));
  expect(await names(read)).not.toContain(enable);
  expect(await names(pm)).not.toContain(inspect);
  const call = (token: string, name: string, args: object = {}) =>
    request(app)
      .post('/api/agent/tools/' + name)
      .set('Authorization', 'Bearer ' + token)
      .send(args);
  const initial = await call(read, inspect).expect(200);
  expect(initial.text).not.toContain(secret);
  expect(initial.text).not.toContain('synthetic');
  expect(initial.body.result).toMatchObject({
    mailboxLinkedToCaller: true,
    justcall: { enabled: false, webhookSecretConfigured: true },
  });
  const wix = { channel: 'website', confirmFutureOnly: true };
  for (const token of [read, pm]) await call(token, enable, wix).expect(403);
  for (const route of ['/configure', '/preview'])
    await request(app)
      .post(api + route)
      .set('Authorization', 'Bearer ' + write)
      .send({ channel: 'website', enabled: true })
      .expect(403);
  await call(write, enable, { channel: 'website' }).expect(400);
  await call(write, enable, { ...wix, enabled: false }).expect(400);
  await call(write, enable, { ...wix, configuredAt: '2020-01-01' }).expect(400);
  await call(write, enable, { ...wix, channel: 'text', label: line }).expect(409);
  expect(requests).toHaveLength(0);
  await call(write, enable, { ...wix, channel: 'email', label: 'INBOX' }).expect(409);
  expect(await db.select().from(feeds)).toHaveLength(0);
  await setIntegrationSetting(db, 'justcall', { enabled: true }, null);
  const start = Date.now();
  await call(write, enable, wix).expect(200);
  await call(write, enable, { ...wix, channel: 'email', label: 'Sales requests' }).expect(200);
  for (const channel of ['text', 'missed_call'])
    await call(write, enable, { ...wix, channel, label: line }).expect(200);
  const saved = await db.select().from(feeds);
  expect(saved).toHaveLength(4);
  expect(saved.every((f) => f.enabled && +f.configuredAt >= start && f.configuredBy === owner.id)).toBe(true);
  await call(write, enable, { ...wix, channel: 'text', label: mobile }).expect(409);
  expect(await db.select().from(feeds)).toEqual(saved);
  expect(requests.every((u) => /\/(profile|labels)$/.test(u.pathname))).toBe(true);
  const log = await db.select().from(auditLog).where(eq(auditLog.action, 'inquiry.source_configured'));
  expect(log).toHaveLength(4);
  expect(log.every((e) => e.actorKind === 'bot' && e.actorUserId === owner.id)).toBe(true);
  expect(JSON.stringify(log)).not.toContain(line);
});
