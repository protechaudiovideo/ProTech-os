import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import type { InquiryFacts } from '@shared/inquiries';
import { auditLog, customers, leads, properties, salesInquiries, serviceTickets, timelineEvents } from '@shared/schema';
import { parseMail } from '../../server/crm/inquiries/mail-parser';
import { capture } from '../../server/crm/inquiries/store';
import { BUSINESS_MAILBOX } from '../../server/purchasing/ledger-mail';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { botTokens } from './projects/bot-tools';

const api = '/api/crm/inquiries';
const email = 'builder@fixture.test';
const receivedAt = new Date().toISOString();
const input = (facts: InquiryFacts) => ({ channel: 'email' as const, sourceId: randomUUID(), receivedAt, facts });
let admin: Awaited<ReturnType<typeof loggedIn>>;
beforeEach(async () => {
  await resetDb();
  const owner = await createUser({ role: 'admin', email: 'reviewer@fixture.test' });
  admin = await loggedIn(owner.email);
});

it('holds a new builder’s direct email before creating a contact or callback and preserves one private original', async () => {
  const message = 'Please estimate three homes. Two in Northfield and the third in Southfield.';
  const mail = parseMail({
    id: 'builder-referral', internalDate: String(Date.now()), labelIds: ['Sales'],
    payload: {
      mimeType: 'text/plain', body: { data: Buffer.from(message).toString('base64url') },
      headers: [
        { name: 'From', value: 'Builder Fixture <' + email + '>' },
        { name: 'To', value: BUSINESS_MAILBOX },
        { name: 'Subject', value: 'Builder referral' },
        { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=fixture.test' },
      ],
    },
  }, 'email', 'Sales')!;
  expect(mail.hold).toBeUndefined();
  const ingest = () => capture(db, null, mail.input, 'gmail');
  const { row } = await ingest();
  expect(row).toMatchObject({ state: 'review', customerId: null, leadId: null, ticketId: null });
  expect(row.reason).toMatch(/propert/i);
  expect(await ingest()).toMatchObject({ duplicate: true, row: { id: row.id, state: 'review' } });
  expect(await db.select().from(salesInquiries)).toHaveLength(1);
  expect(await db.select().from(customers)).toHaveLength(0);
  expect(await db.select().from(properties)).toHaveLength(0);
  expect(await db.select().from(leads)).toHaveLength(0);
  expect(await db.select().from(timelineEvents)).toHaveLength(0);
  expect((await admin.get('/api/crm/calls').expect(200)).body.count).toBe(0);
  const list = (await admin.get(api).expect(200)).body;
  expect(list.items).toMatchObject([{ id: row.id, state: 'review' }]);
  expect(JSON.stringify([list, await db.select().from(auditLog)])).not.toContain('Northfield');
  const detail = (await admin.get(api + '/' + row.id).expect(200)).body;
  expect(detail.facts.message).toContain(message);
  expect(detail.originalUrl).toContain('builder-referral');
  const field = await createUser({ role: 'technician', email: 'field@fixture.test' });
  await (await loggedIn(field.email)).get(api + '/' + row.id).expect(403);
  const decision = { version: detail.version, decision: 'new_lead' };
  const chosen = (await admin.post(api + '/' + row.id + '/review').send(decision).expect(200)).body;
  await admin.post(api + '/' + row.id + '/review').send(decision).expect(409);
  expect(await ingest()).toMatchObject({ duplicate: true, row: { id: row.id, state: 'lead', leadId: chosen.leadId } });
  expect(await db.select().from(leads)).toHaveLength(1);
});

it('catches different streets, explicit counts and property conflicts even without an established sender', async () => {
  const cases: InquiryFacts[] = [
    { message: 'Builder introduction\n\n172 Larch Road plus Pelican Road in Northfield and a third in Southfield.' },
    { message: 'Quote 214 Clover Lane and 8 Finch Street.' },
    { message: 'The prewire addresses are 214 and 216 Clover Lane.' },
    { message: 'We have a multi-site lighting project.' },
    { message: 'Two new homes for prewire, separate plans attached.' },
    { message: 'Several detached houses for wiring.' },
    { message: 'Three new build homes need network designs.' },
    { message: 'Pricing for 3 distinct properties.' },
    { work: 'Lighting at both sites', projectRef: 'referral' },
    { address1: '132 W Fern Road', message: 'The installation is at 63 Laurel Dr.' },
  ];
  for (const [index, facts] of cases.entries()) {
    const saved = (await admin.post(api).send(input({ email: `builder${index}@fixture.test`, ...facts })).expect(201)).body;
    expect(saved, facts.message ?? facts.work).toMatchObject({ state: 'review', customerId: null, leadId: null });
  }
  expect(await db.select().from(customers)).toHaveLength(0);
});

it('continues filing one home with several rooms, products and repeated spellings of its address', async () => {
  const cases: InquiryFacts[] = [
    { message: 'Please quote three rooms and two TVs for one home.' },
    { message: 'Need 2 and 3 speakers in rooms on Cedar Street.' },
    { message: 'At 90 Cedar Avenue please add 2 driveway cameras and 3 lights along the way.' },
    { address1: '273 W 5th Avenue', message: 'The rooms are at 273 West 5th Ave.' },
    { message: '77 Juniper Road and 77 Juniper Rd. are the same location.' },
    { message: 'We need 3 home theater speakers and 2 home office displays.' },
    { address1: '18 North Willow Street', message: '3 TVs at 18 N. Willow St. Again, 18 North Willow Street.' },
    { message: '77 Juniper Road plus audio, shades and lighting at 77 Juniper Rd.' },
  ];
  for (const [index, facts] of cases.entries()) {
    const saved = (await admin.post(api).send(input({ email: `single${index}@fixture.test`, ...facts })).expect(201)).body;
    expect(saved, facts.message).toMatchObject({ state: 'lead', leadId: expect.any(String) });
  }
});

it('requires explicit property review for an existing contact through the CRM tools and preserves standalone service', async () => {
  const [client] = await db.insert(customers).values({ displayName: 'Synthetic client', email }).returning();
  const [site] = await db.insert(properties).values({ customerId: client.id, address1: '19 Juniper Rd Unit 4' }).returning();
  const [lead] = await db.insert(leads).values({ customerId: client.id, propertyId: site.id, title: 'Prewire' }).returning();
  const { mint } = await botTokens('Site review', 'project_manager');
  const token = await mint(['crm:write']);
  const tool = (name: string, args: object) => request(app).post('/api/agent/tools/crm_' + name)
    .set('Authorization', 'Bearer ' + token).send(args);
  const referral = input({ email, work: 'Prewire', message: 'Can we get an estimate for two properties?' });
  const saved = (await tool('capture_inquiry', referral).expect(200)).body.result;
  expect(saved).toMatchObject({ state: 'review', leadId: null, ticketId: null });
  const current = (await tool('get_inquiry', { inquiryId: saved.id }).expect(200)).body.result;
  expect(current.facts).toEqual(referral.facts);
  const chosen = (await tool('review_inquiry', {
    inquiryId: saved.id, version: current.version, decision: 'attach',
    customerId: client.id, propertyId: site.id, leadId: lead.id,
  }).expect(200)).body.result;
  expect(chosen).toMatchObject({ state: 'lead', leadId: lead.id });
  const issue = input({ email, address1: '19 Juniper Road Unit 4', message: 'Three speakers stopped working.' });
  const result = (await admin.post(api).send(issue).expect(201)).body;
  expect(result).toMatchObject({ state: 'service', customerId: client.id, leadId: null });
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
  expect(await db.select().from(leads)).toHaveLength(1);
});

const receive = async (facts: InquiryFacts) =>
  (await admin.post(api).send(input({ email, ...facts })).expect(201)).body;

it('holds different explicit apartments or suites for an unrecognized sender, including structured addresses', async () => {
  for (const facts of [
    { message: 'Estimate for 117 Sample Street Apt 2 plus 117 Sample St. Apt 6.' },
    { address1: '117 Sample St Apt 2', message: 'Install at 117 Sample Street Apartment 6.' },
    { address1: '117 Sample St', address2: 'Suite A', message: 'Quote the work in Suite B.' },
    { message: 'Quote for 117 Sample St #2 and 117 Sample Street #6.' },
    { message: 'Please price suites A and B at 34 Terrace Road.' },
  ]) {
    expect(await receive(facts), facts.message).toMatchObject({ state: 'review', customerId: null, leadId: null });
  }
  expect(await db.select().from(customers)).toHaveLength(0);
});

it('checks a known installation unit against prose even for an exact sender and a single saved site', async () => {
  const [client] = await db.insert(customers).values({ displayName: 'Suite fixture', email }).returning();
  await db.insert(properties).values({ customerId: client.id, address1: '30 Fixture Ave', address2: 'Suite A' });
  for (const message of ['Estimate for 30 Fixture Ave, Suite B.', 'No signal in Ste. B.']) {
    expect(await receive({ message }), message).toMatchObject({ state: 'review', leadId: null, ticketId: null });
  }
  expect(await receive({ message: 'Two TV screens stopped working in Suite A.' })).toMatchObject({
    state: 'service', customerId: client.id,
  });
  expect(await db.select().from(serviceTickets)).toHaveLength(1);
});

it('checks explicit unit history even without a saved property or a new street in the reply', async () => {
  const original = await receive({ message: 'Estimate for 25 Westview Road, Apt 4B.', projectRef: 'design' });
  expect(original.state).toBe('lead');
  expect(await db.select().from(properties)).toHaveLength(0);
  const same = await receive({ message: 'Same 25 Westview Rd. Apartment #4B. TV #1 and TV #2.', projectRef: 'design' });
  expect(same.leadId).toBe(original.leadId);
  for (const message of ['25 Westview Rd Apt 5A', 'For apartment 5A please.']) {
    expect(await receive({ message, projectRef: 'design' }), message).toMatchObject({ state: 'review', leadId: null });
  }
  expect(await db.select().from(leads)).toHaveLength(1);
});

it('keeps single-suite and device-only requests separate from explicit property conflicts', async () => {
  for (const [index, message] of [
    'Please quote two speakers in Suite A.',
    'Install in 17 Sample St Apt 2 and 17 Sample Street Apartment 2 only.',
    'Install in 17 Sample St #2 and 17 Sample Street #2 only.',
    'Quote 2 access points at 50 Juniper Rd Suite A. Same 50 Juniper Road.',
    'Install two TVs at 6 Berry Rd Suite 2 and add two speakers.',
    'Two devices at 10 Terrace Road, Apt 3. TV #1 and TV #2.',
    'We have 2 outdoor units, one per zone.',
    'Estimate for speaker unit #1 and speaker unit #2 at 22 Alder Lane.',
  ].entries()) {
    expect((await receive({ email: `suite${index}@fixture.test`, message })).state, message).toBe('lead');
  }
  expect((await receive({ message: 'Quote three homes with separate plans.' })).state).toBe('review');
});
