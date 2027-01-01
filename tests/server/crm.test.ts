import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { projects as clockProjects } from '@shared/schema/timeclock';
import { accountingLinks } from '@shared/schema/accounting';
import { customers, matchReviews, notifications, products, projects, properties, syncRuns, timelineEvents } from '@shared/schema';
import { DToolsError, paced, setDToolsGet, type DToolsGet, type DtClient, type DtProduct, type DtProject } from '../../server/integrations/dtools';
import { runDToolsSync } from '../../server/crm/dtools-sync';
import { addressKey, matchCustomer, normAddress, normName, normPhone } from '../../server/crm/matching';
import { remindFollowUps } from '../../server/crm/pipeline';
import { resetEnvCache } from '../../server/env';
import { runJob } from '../../server/platform/jobs';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

// ---------- Fake D-Tools ----------
let fakeClients: DtClient[] = [];
let fakeProjects: DtProject[] = [];
let fakeProducts: DtProduct[] = [];
const calls: string[] = [];

const realFake: DToolsGet = async (path, query) => {
    calls.push(path);
    const page = Number(query.page ?? 1);
    const slice = <T,>(all: T[]) => all.slice((page - 1) * 100, page * 100);
    if (path === '/Clients/GetClients') return { clients: slice(fakeClients).map(({ id, name, modifiedDate, isActive }) => ({ id, name, modifiedDate, isActive })), totalClients: fakeClients.length };
    if (path === '/Clients/GetClient') return fakeClients.find((c) => c.id === query.id);
    if (path === '/Projects/GetProjects') return { projects: slice(fakeProjects), totalProjects: fakeProjects.length };
    if (path === '/Products/GetProducts') return { products: slice(fakeProducts), totalProducts: fakeProducts.length };
    throw new Error(`unexpected ${path}`);
};
function installFake() {
  setDToolsGet(realFake);
}

beforeAll(() => {
  process.env.DTOOLS_API_KEY = 'test-key';
  process.env.DTOOLS_BASIC_AUTH = 'Basic dGVzdA==';
  resetEnvCache();
  installFake();
});
afterAll(() => {
  delete process.env.DTOOLS_API_KEY;
  delete process.env.DTOOLS_BASIC_AUTH;
  resetEnvCache();
});

beforeEach(async () => {
  await resetDb();
  calls.length = 0;
  fakeClients = [
    {
      id: 'dt-c1', name: 'Smith Residence', type: 'Residential', number: 'C-1001', email: 'jane@smith.example', phone: '(610) 555-0101', mobile: null,
      modifiedDate: '2026-11-01T10:00:00Z', isActive: true,
      billingAddress: { addressLine1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010' },
      siteAddresses: [{ name: 'Shore house', addressLine1: '4 Beach Ave', city: 'Ocean City', state: 'NJ', postalCode: '08226' }],
      contacts: [{ id: 'dt-p1', name: 'Jane Smith', email: 'jane@smith.example', mobile: '610-555-0199', isPrimary: true }],
    },
    { id: 'dt-c2', name: 'Acme Dental', type: 'Commercial', email: 'office@acme.example', phone: '215 555 0102', modifiedDate: '2026-11-02T10:00:00Z', isActive: false, contacts: [] },
  ];
  fakeProjects = [
    { id: 'dt-j1', clientId: 'dt-c1', name: 'Theater', number: 'P-2001', systemState: 'Active', stage: 'Install', stageGroup: 'In Progress', price: 25499.99, projectManager: 'Mike', createdDate: '2026-10-01T12:00:00Z', modifiedDate: '2026-11-01T12:00:00Z' },
    { id: 'dt-j2', clientId: 'dt-c2', name: 'Lobby audio', systemState: 'Completed', createdDate: '2026-09-01T12:00:00Z', modifiedDate: '2026-09-15T12:00:00Z' },
  ];
  fakeProducts = [
    { id: 'dt-x1', name: 'Sonos Amp', brand: 'Sonos', model: 'AMP', partNumber: 'AMPG1US1BLK', category: 'Audio', unitCost: 450, unitPrice: 699, msrp: 699, isActive: true, modifiedDate: '2026-11-01T00:00:00Z', images: [{ url: 'https://img.example/amp.png', isDefault: true }] },
  ];
});

describe('matching', () => {
  it('normalizes phones and street names', () => {
    expect(normPhone('+1 (610) 555-0101')).toBe(normPhone('610.555.0101'));
    expect(normAddress('12 Oak Street')).toBe(normAddress('12 oak st.'));
  });

  it('matches by email, then phone, then name and address; several matches are not guessed', async () => {
    await runDToolsSync(db, { trigger: 'manual' });
    const smith = (await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1')))[0]!;
    expect(await matchCustomer(db, { email: 'JANE@smith.example' })).toEqual({ status: 'matched', customerId: smith.id, method: 'email' });
    expect(await matchCustomer(db, { phone: '610 555 0199' })).toEqual({ status: 'matched', customerId: smith.id, method: 'phone' }); // contact mobile
    expect(await matchCustomer(db, { name: 'smith residence', address1: '4 Beach Avenue' })).toEqual({ status: 'matched', customerId: smith.id, method: 'name_address' });
    expect(await matchCustomer(db, { email: 'nobody@example.com' })).toEqual({ status: 'none' });
    await db.insert(customers).values({ displayName: 'Jane again', email: 'jane@smith.example' });
    expect((await matchCustomer(db, { email: 'jane@smith.example' })).status).toBe('several');
  });
});

describe('D-Tools import', () => {
  it('imports customers, addresses, contacts, projects and products, read-only', async () => {
    const { counts } = await runDToolsSync(db, { trigger: 'manual' });
    expect(counts).toMatchObject({ clientsSeen: 2, customersCreated: 2, propertiesUpserted: 2, contactsUpserted: 1, projectsCreated: 2, productsCreated: 1, finished: true });
    expect(calls.every((c) => c.includes('/Get'))).toBe(true); // only GET endpoints exist in the client
    const [smith] = await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1'));
    expect(smith).toMatchObject({ displayName: 'Smith Residence', kind: 'residential', number: 'C-1001', source: 'dtools', isActive: true });
    const [acme] = await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c2'));
    expect(acme).toMatchObject({ kind: 'commercial', companyName: 'Acme Dental', isActive: false });
    const props = await db.select().from(properties).where(eq(properties.customerId, smith!.id));
    expect(props.map((p) => [p.label, p.isBilling]).sort()).toEqual([['Billing', true], ['Shore house', false]]);
    const [theater] = await db.select().from(projects).where(eq(projects.dtoolsId, 'dt-j1'));
    expect(theater).toMatchObject({ customerId: smith!.id, priceCents: 2549999, status: 'active', dtoolsStage: 'Install' });
    const [lobby] = await db.select().from(projects).where(eq(projects.dtoolsId, 'dt-j2'));
    expect(lobby!.status).toBe('completed');
    const [amp] = await db.select().from(products);
    expect(amp).toMatchObject({ brand: 'Sonos', unitCostCents: 45000, unitPriceCents: 69900, imageUrl: 'https://img.example/amp.png' });
    const events = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, smith!.id));
    expect(events.map((e) => e.title)).toContain('Project P-2001 Theater created in D-Tools');
  });

  it('a second run reads only what changed', async () => {
    await runDToolsSync(db, { trigger: 'manual' });
    calls.length = 0;
    const second = await runDToolsSync(db, { trigger: 'manual' });
    expect(second.counts).toMatchObject({ customersUnchanged: 2, customersUpdated: 0, projectsUpdated: 0, productsUpdated: 0 });
    expect(calls.filter((c) => c === '/Clients/GetClient')).toHaveLength(0);
    fakeClients[0]!.email = 'jane.new@smith.example';
    fakeClients[0]!.modifiedDate = '2026-12-01T10:00:00Z';
    const third = await runDToolsSync(db, { trigger: 'manual' });
    expect(third.counts.customersUpdated).toBe(1);
    const [smith] = await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1'));
    expect(smith!.email).toBe('jane.new@smith.example');
  });

  it('stops at its time budget and finishes on the next run', async () => {
    fakeClients = Array.from({ length: 30 }, (_, i) => ({ id: `bulk-${i}`, name: `Client ${i}`, modifiedDate: '2026-11-01T00:00:00Z', isActive: true }));
    const first = await runDToolsSync(db, { trigger: 'manual', budgetMs: 1 });
    expect(first.counts.finished).toBe(false);
    const rest = await runDToolsSync(db, { trigger: 'manual' });
    expect(rest.counts.finished).toBe(true);
    expect((await db.select().from(customers)).length).toBe(30);
  });

  it('when D-Tools keeps saying "slow down", the run keeps its progress and the next run finishes', async () => {
    let details = 0;
    setDToolsGet(async (path, query) => {
      if (path === '/Clients/GetClient' && ++details === 2) throw new DToolsError(429, 'D-Tools answered 429.');
      return realFake(path, query);
    });
    try {
      const first = await runDToolsSync(db, { trigger: 'manual' });
      expect(first.counts).toMatchObject({ finished: false, customersCreated: 1 });
      const [run] = await db.select().from(syncRuns);
      expect(run).toMatchObject({ status: 'ok', error: expect.stringMatching(/slow down/) });
      expect((await runDToolsSync(db, { trigger: 'manual' })).counts).toMatchObject({ finished: true, customersCreated: 1, customersUnchanged: 1 });
    } finally {
      installFake();
    }
  });

  it('paces calls and retries a 429, waiting as long as D-Tools asks', async () => {
    const waits: number[] = [];
    const answers = [new Response('', { status: 429, headers: { 'retry-after': '3' } }), new Response('', { status: 429 }), new Response('{}', { status: 200 })];
    const res = await paced(async () => answers.shift()!, async (ms) => { waits.push(ms); });
    expect(res.status).toBe(200);
    expect(waits.filter((w) => w >= 1000)).toEqual([3000, 4000]);
  });

  it('puts customers sharing an email or phone on the review list once, never merging them', async () => {
    fakeClients[1]!.phone = '610-555-0101'; // same as Smith
    await runDToolsSync(db, { trigger: 'manual' });
    await runDToolsSync(db, { trigger: 'manual' });
    const reviews = await db.select().from(matchReviews);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({ source: 'possible-duplicate', reason: 'possible_duplicate', status: 'pending' });
    expect((await db.select().from(customers)).length).toBe(2);
  });

  it('D-51: records copied from D-Tools are edited here like any other (no D-Tools lock)', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' });
    await runDToolsSync(db, { trigger: 'manual' });
    const [smith] = await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c1'));
    const pm = await loggedIn('pm@example.com');
    const edited = await pm.patch(`/api/crm/customers/${smith!.id}`).send({ email: 'x@example.com', notes: 'Gate code is with Mike' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ email: 'x@example.com', notes: 'Gate code is with Mike', dtoolsId: 'dt-c1' }); // provenance stays
    const [address] = await db.select().from(properties).where(eq(properties.customerId, smith!.id));
    expect((await pm.patch(`/api/crm/properties/${address!.id}`).send({ label: 'Main house' })).status).toBe(200);
  });

  it('D-51: the D-Tools connection test, import and hourly job are gone; the read-only status stays', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    for (const path of ['test', 'sync', 'run-job']) {
      const res = await admin.post(`/api/crm/dtools/${path}`);
      expect(res.status, path).toBe(410);
      expect(res.body.code).toBe('dtools_removed');
    }
    expect((await admin.get('/api/crm/dtools/status')).status).toBe(200);
    await expect(runJob(db, 'dtools-sync')).rejects.toThrow(/Unknown job/);
  });

  it('only Customers "manage" can see the review list', async () => {
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // crm: edit
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get('/api/crm/reviews')).status).toBe(403);
  });
});

describe('customers', () => {
  it('lists and searches, including by address', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' }); // crm: view
    await runDToolsSync(db, { trigger: 'manual' });
    const tech = await loggedIn('tech@example.com');
    const all = await tech.get('/api/crm/customers?active=all');
    expect(all.body.total).toBe(2);
    expect((await tech.get('/api/crm/customers')).body.total).toBe(1); // inactive hidden by default
    expect((await tech.get('/api/crm/customers?q=Beach&active=all')).body.items[0].displayName).toBe('Smith Residence');
    expect((await tech.get('/api/crm/customers?q=C-1001')).body.total).toBe(1);
    const smith = (await tech.get('/api/crm/customers?q=Smith')).body.items[0];
    expect(smith).toMatchObject({ city: 'Ocean City', openLeads: 0 }); // the site address comes before billing
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    await (await loggedIn('va@example.com')).post('/api/crm/leads').send({ customerId: smith.id, title: 'Shore house audio' });
    const after = (await tech.get('/api/crm/customers?q=Smith')).body.items[0];
    expect(after.openLeads).toBe(1);
    // "Last activity" (plan 5.11): the new lead is on the customer's timeline.
    expect(after.lastActivityAt).toBeTruthy();
  });

  it('view-only roles cannot add customers', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    const tech = await loggedIn('tech@example.com');
    expect((await tech.post('/api/crm/customers').send({ displayName: 'New' })).status).toBe(403);
  });

  it('a manual customer with an address is created, editable, and starts its timeline', async () => {
    await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val' }); // crm: edit
    const va = await loggedIn('va@example.com');
    const res = await va.post('/api/crm/customers').send({ displayName: 'Lee Family', email: 'lee@example.com', property: { address1: '9 Elm Rd', city: 'Wayne', state: 'PA' } });
    expect(res.status).toBe(201);
    const detail = await va.get(`/api/crm/customers/${res.body.id}`);
    expect(detail.body.properties[0].address1).toBe('9 Elm Rd');
    expect((await va.patch(`/api/crm/customers/${res.body.id}`).send({ phone: '484-555-0100' })).body.phone).toBe('484-555-0100');
    const tl = await va.get(`/api/crm/customers/${res.body.id}/timeline`);
    expect(tl.body.items[0].title).toBe('Customer added by Val');
    await va.post(`/api/crm/customers/${res.body.id}/notes`).send({ kind: 'call', title: 'Called about a quote' });
    expect((await va.get(`/api/crm/customers/${res.body.id}/timeline?kind=call`)).body.items).toHaveLength(1);
  });

  it('hides product costs unless the person manages Customers', async () => {
    await createUser({ email: 'tech@example.com', role: 'technician' });
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await runDToolsSync(db, { trigger: 'manual' });
    expect((await (await loggedIn('tech@example.com')).get('/api/crm/products')).body.items[0].unitCostCents).toBeNull();
    expect((await (await loggedIn('admin@example.com')).get('/api/crm/products')).body.items[0].unitCostCents).toBe(45000);
  });
});

describe('pipeline and follow-ups', () => {
  it('creates a lead with a new customer and a follow-up, moves it, and records the timeline', async () => {
    const va = await createUser({ email: 'va@example.com', role: 'virtual_assistant', name: 'Val' });
    const a = await loggedIn('va@example.com');
    const lead = await a.post('/api/crm/leads').send({
      newCustomer: { displayName: 'Park Residence', phone: '610-555-0300' }, title: 'Whole-home audio', source: 'phone',
      followUp: { dueOn: '2026-12-10', note: 'Call back about the walkthrough' },
    });
    expect(lead.status).toBe(201);
    expect(lead.body.ownerUserId).toBe(va.id);
    const moved = await a.patch(`/api/crm/leads/${lead.body.id}`).send({ stage: 'discovery_call' });
    expect(moved.body.stage).toBe('discovery_call');
    await a.patch(`/api/crm/leads/${lead.body.id}`).send({ status: 'won' });
    const tl = (await a.get(`/api/crm/customers/${lead.body.customerId}/timeline`)).body.items.map((e: { title: string }) => e.title);
    expect(tl).toEqual(expect.arrayContaining(['New lead: Whole-home audio (Lead)', 'Whole-home audio: Lead → Discovery call', 'Whole-home audio: won']));
    const mine = await a.get('/api/crm/follow-ups');
    expect(mine.body).toHaveLength(1);
    await a.patch(`/api/crm/follow-ups/${mine.body[0].id}`).send({ done: true });
    expect((await a.get('/api/crm/follow-ups')).body).toHaveLength(0);
  });

  it('a lead needs exactly one of an existing or new customer', async () => {
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    const a = await loggedIn('va@example.com');
    expect((await a.post('/api/crm/leads').send({ title: 'No one' })).status).toBe(400);
  });

  it('reminds each person once a day about follow-ups due or overdue', async () => {
    const va = await createUser({ email: 'va@example.com', role: 'virtual_assistant' });
    const a = await loggedIn('va@example.com');
    await a.post('/api/crm/leads').send({ newCustomer: { displayName: 'A' }, title: 'One', followUp: { dueOn: '2026-12-01' } });
    await a.post('/api/crm/leads').send({ newCustomer: { displayName: 'B' }, title: 'Two', followUp: { dueOn: '2026-12-09' } });
    await a.post('/api/crm/leads').send({ newCustomer: { displayName: 'C' }, title: 'Later', followUp: { dueOn: '2026-12-20' } });
    expect(await remindFollowUps(db, '2026-12-09')).toBe(1);
    expect(await remindFollowUps(db, '2026-12-09')).toBe(0);
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, va.id));
    expect(n).toMatchObject({ title: '2 follow-ups due', body: '1 overdue.' });
  });
});

describe('customer links', () => {
  it('creates, replaces and revokes the one link; the public page shows no internal data', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // crm: edit, not manage
    const admin = await loggedIn('admin@example.com');
    const c = await admin.post('/api/crm/customers').send({ displayName: 'Lee Family', notes: 'secret internal note' });
    expect((await (await loggedIn('pm@example.com')).post(`/api/crm/customers/${c.body.id}/link`)).status).toBe(403);

    const first = await admin.post(`/api/crm/customers/${c.body.id}/link`);
    const token1 = first.body.url.split('/c/')[1];
    const pub = await request(app).get(`/api/public/customer-link/${token1}`);
    expect(pub.status).toBe(200);
    expect(pub.body).toEqual({ customerName: 'Lee Family', proposals: [], signatures: [] });
    expect(JSON.stringify(pub.body)).not.toContain('secret');

    const second = await admin.post(`/api/crm/customers/${c.body.id}/link`);
    const token2 = second.body.url.split('/c/')[1];
    expect((await request(app).get(`/api/public/customer-link/${token1}`)).status).toBe(404);
    expect((await request(app).get(`/api/public/customer-link/${token2}`)).status).toBe(200);
    await admin.delete(`/api/crm/customers/${c.body.id}/link`);
    expect((await request(app).get(`/api/public/customer-link/${token2}`)).status).toBe(404);
    expect((await admin.get(`/api/crm/customers/${c.body.id}/link`)).body.active).toBe(false);
  });
});

describe('timeline import', () => {
  it('adds matched history, sends the rest to review, and is safe to repeat', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    await runDToolsSync(db, { trigger: 'manual' });
    const admin = await loggedIn('admin@example.com');
    const events = [
      { sourceRef: 'notion:1', kind: 'call', occurredAt: '2026-10-20T13:05:00Z', title: 'Call about the theater', match: { email: 'jane@smith.example' } },
      { sourceRef: 'notion:2', kind: 'note', occurredAt: '2026-10-21T13:05:00Z', title: 'Unknown caller', match: { phone: '999-555-0000' } },
    ];
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events })).body).toEqual({ added: 1, alreadyThere: 0, toReview: 1, skipped: 0 });
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events })).body).toEqual({ added: 0, alreadyThere: 2, toReview: 0, skipped: 0 });
    const reviews = (await admin.get('/api/crm/reviews')).body;
    const pending = reviews.items.find((r: { sourceRef: string }) => r.sourceRef === 'notion:2');
    const [acme] = await db.select().from(customers).where(eq(customers.dtoolsId, 'dt-c2'));
    expect((await admin.post(`/api/crm/reviews/${pending.id}/resolve`).send({ customerId: acme!.id })).status).toBe(200);
    const tl = await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, acme!.id));
    expect(tl.map((e) => e.title)).toContain('Unknown caller');
  });
});

describe('importing a source record with many entries (Notion client profiles)', () => {
  const profile = (extra: object[] = []) => [
    { sourceRef: 'notion:p1:profile', group: 'notion:p1', groupLabel: 'Notion profile: Day, John', kind: 'document', occurredAt: '2026-12-07T12:00:00Z', title: 'Client profile', match: { name: 'Day, John', address1: '4A Wood Road, Wilmington' } },
    { sourceRef: 'notion:p1:d1', group: 'notion:p1', groupLabel: 'Notion profile: Day, John', kind: 'call', occurredAt: '2026-10-09T12:00:00Z', title: 'Keep the patio cable', match: { name: 'Day, John', address1: '4A Wood Road, Wilmington' } },
    ...extra,
  ];

  it('matches "Last, First" plus house number and street, even when the street is abbreviated differently', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const c = await admin.post('/api/crm/customers').send({ displayName: 'John Day', property: { address1: '4A Wood Rd' } });
    expect(addressKey('4A Wood Road, Wilmington')).toBe(addressKey('4A Wood Rd'));
    expect(normName('Day, John')).toBe(normName('John Day'));
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: profile() })).body).toMatchObject({ added: 2, toReview: 0 });
    expect((await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, c.body.id))).map((e) => e.title)).toEqual(expect.arrayContaining(['Client profile', 'Keep the patio cable']));
  });

  it('a record that does not match waits as one review item, offers same-name customers, then imports straight to the chosen one', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const c = await admin.post('/api/crm/customers').send({ displayName: 'John Day', property: { address1: '9 Other St' } });
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: profile() })).body).toMatchObject({ added: 0, toReview: 2 });
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    expect(item).toMatchObject({ sourceRef: 'notion:p1', label: 'Notion profile: Day, John', reason: 'same_name_only', details: { candidateIds: [c.body.id] } });
    expect(item.payload.events).toHaveLength(2);
    await admin.post(`/api/crm/reviews/${item.id}/resolve`).send({ customerId: c.body.id });
    expect(await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, c.body.id))).toHaveLength(3); // + "Customer added"
    const later = { sourceRef: 'notion:p1:d2', group: 'notion:p1', kind: 'text', occurredAt: '2026-12-08T12:00:00Z', title: 'New decision', match: { name: 'Day, John' } };
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: profile([later]) })).body).toEqual({ added: 1, alreadyThere: 2, toReview: 0, skipped: 0 });
  });

  it('a business filed in D-Tools under its owner is suggested by address, not linked', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    const owner = await admin.post('/api/crm/customers').send({ displayName: 'Shawn Rice', property: { address1: '1325 North Lee Street' } });
    const ev = { sourceRef: 'notion:s1:profile', group: 'notion:s1', groupLabel: 'Notion profile: Spoke Society', kind: 'document', occurredAt: '2026-11-28T12:00:00Z', title: 'Client profile', match: { name: 'Spoke Society', address1: '1325 N Lee St, Philadelphia' } };
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: [ev] })).body).toMatchObject({ added: 0, toReview: 1 });
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    expect(item).toMatchObject({ reason: 'same_address_only', details: { candidateIds: [owner.body.id] } });
  });

  it('a dismissed record is skipped on later imports', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: profile() });
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    await admin.post(`/api/crm/reviews/${item.id}/dismiss`);
    expect((await admin.post('/api/crm/timeline/import').send({ source: 'notion', events: profile() })).body).toMatchObject({ skipped: 2, toReview: 0 });
  });
});

describe('possible duplicates on the review list', () => {
  beforeEach(() => {
    // Same person entered twice in D-Tools: dt-c1 again as dt-c3, with its own project.
    fakeClients.push({ id: 'dt-c3', name: 'Smith Residence', email: 'jane@smith.example', phone: '(610) 555-0101', number: 'C-1185', modifiedDate: '2026-11-03T10:00:00Z', isActive: true,
      billingAddress: { addressLine1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA' } });
    fakeProjects.push({ id: 'dt-j3', clientId: 'dt-c3', name: 'Service call', number: 'P-2003', systemState: 'Active', modifiedDate: '2026-11-03T12:00:00Z' });
  });
  const ids = async () => Object.fromEntries((await db.select().from(customers)).map((c) => [c.dtoolsId, c]));

  it.each(['billing property', 'Timeclock project', 'QuickBooks link'])('keeps the review open and preserves the original %s on a blocked merge or hide', async (dependency) => {
    if (dependency !== 'billing property') fakeClients.find(c => c.id === 'dt-c3')!.billingAddress = null;
    if (dependency === 'QuickBooks link') fakeProjects = fakeProjects.filter(p => p.clientId !== 'dt-c3');
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await runDToolsSync(db, { trigger: 'manual' });
    const { 'dt-c1': keep, 'dt-c3': dup } = await ids();
    const [job] = await db.select().from(projects).where(eq(projects.dtoolsId, 'dt-j3'));
    if (dependency === 'Timeclock project') {
      await db.insert(clockProjects).values({ name: 'Service call', coreProjectId: job!.id });
    } else if (dependency === 'QuickBooks link') {
      await db.insert(accountingLinks).values({ localType: 'customer', localId: dup!.id, qboType: 'Customer', qboId: 'fixture', origin: 'matched' });
    }
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    for (const action of [{ outcome: 'same_person', keepCustomerId: keep!.id }, { outcome: 'removed', removeCustomerIds: [dup!.id] }]) {
      const result = await admin.post(`/api/crm/reviews/${item.id}/resolve`).send(action).expect(409);
      expect(result.body.code).toBe('customer_dependencies');
    }
    expect((await ids())['dt-c3']).toMatchObject({ mergedIntoId: null, removedAt: null });
    expect((await db.select().from(matchReviews).where(eq(matchReviews.id, item.id)))[0]?.status).toBe('pending');
    if (job) expect((await db.select().from(projects).where(eq(projects.id, job.id)))[0]?.customerId).toBe(dup!.id);
    if (dependency === 'billing property') expect(await db.select().from(properties).where(eq(properties.customerId, dup!.id))).toHaveLength(1);
    if (dependency === 'Timeclock project') expect(await db.select().from(clockProjects).where(eq(clockProjects.coreProjectId, job!.id))).toHaveLength(1);
    if (dependency === 'QuickBooks link') expect(await db.select().from(accountingLinks).where(eq(accountingLinks.localId, dup!.id))).toHaveLength(1);
  });

  it('"same person" folds a duplicate with a bare project into the kept record, and the hourly import keeps it that way', async () => {
    fakeClients.find(c => c.id === 'dt-c3')!.billingAddress = null;
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await runDToolsSync(db, { trigger: 'manual' });
    const { 'dt-c1': keep, 'dt-c3': dup } = await ids();
    const journal = await admin.post('/api/projects/field-reports').send({
      title: 'Service visit', date: '2026-01-02', customerId: dup!.id, sections: { done: ['Adjusted levels'] },
    }).expect(201);
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    expect((await admin.post(`/api/crm/reviews/${item.id}/resolve`).send({ outcome: 'same_person', keepCustomerId: 'not-in-group' })).status).toBe(400);
    expect((await admin.post(`/api/crm/reviews/${item.id}/resolve`).send({ outcome: 'same_person', keepCustomerId: keep!.id })).body).toEqual({ ok: true, outcome: 'same_person' });
    const [p3] = await db.select().from(projects).where(eq(projects.dtoolsId, 'dt-j3'));
    expect(p3!.customerId).toBe(keep!.id);
    const entry = await admin.get('/api/projects/field-reports/' + journal.body.id).expect(200);
    expect(entry.body).toMatchObject({ customerId: keep!.id, revision: 2, needsReview: false });
    expect((await admin.get('/api/crm/customers?q=Smith')).body.total).toBe(1);
    expect((await matchCustomer(db, { email: 'jane@smith.example' })).status).toBe('matched');
    // D-Tools changes the duplicate and its project again: still folded, project still on the kept record.
    fakeClients.find((c) => c.id === 'dt-c3')!.modifiedDate = '2026-12-01T00:00:00Z';
    fakeProjects.find((p) => p.id === 'dt-j3')!.modifiedDate = '2026-12-01T00:00:00Z';
    await runDToolsSync(db, { trigger: 'manual' });
    expect((await ids())['dt-c3']!.mergedIntoId).toBe(keep!.id);
    expect((await db.select().from(projects).where(eq(projects.dtoolsId, 'dt-j3')))[0]!.customerId).toBe(keep!.id);
    expect((await db.select().from(matchReviews)).filter((r) => r.status === 'pending')).toHaveLength(0);
    const tl = (await admin.get(`/api/crm/customers/${keep!.id}/timeline`)).body.items.map((e: { title: string }) => e.title);
    expect(tl).toContain('Duplicate record C-1185 folded into this customer (same person)');
    expect((await admin.get(`/api/crm/customers/${dup!.id}`)).body.customer.mergedIntoId).toBe(keep!.id);
  });

  it('"remove" hides an unlinked record without touching D-Tools, survives the next import, and can be restored', async () => {
    fakeClients.find(c => c.id === 'dt-c3')!.billingAddress = null;
    fakeProjects = fakeProjects.filter(p => p.clientId !== 'dt-c3');
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await runDToolsSync(db, { trigger: 'manual' });
    const { 'dt-c3': dup } = await ids();
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    await admin.post(`/api/crm/reviews/${item.id}/resolve`).send({ outcome: 'removed', removeCustomerIds: [dup!.id] });
    expect((await admin.get('/api/crm/customers?q=Smith')).body.total).toBe(1);
    fakeClients.find((c) => c.id === 'dt-c3')!.modifiedDate = '2026-12-01T00:00:00Z';
    await runDToolsSync(db, { trigger: 'manual' });
    expect((await ids())['dt-c3']!.removedAt).not.toBeNull();
    expect((await admin.get('/api/crm/customers?q=Smith')).body.total).toBe(1);
    await admin.post(`/api/crm/customers/${dup!.id}/restore`);
    expect((await admin.get('/api/crm/customers?q=Smith')).body.total).toBe(2);
  });

  it('"different" changes nothing', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const admin = await loggedIn('admin@example.com');
    await runDToolsSync(db, { trigger: 'manual' });
    const [item] = (await admin.get('/api/crm/reviews')).body.items;
    expect((await admin.post(`/api/crm/reviews/${item.id}/resolve`).send({ outcome: 'different' })).body.outcome).toBe('different');
    expect((await admin.get('/api/crm/customers?q=Smith')).body.total).toBe(2);
  });
});

describe('GrokBot CRM tools', () => {
  it('reads and updates the CRM with crm scopes', async () => {
    await createUser({ email: 'admin@example.com', role: 'admin' });
    const bot = await createUser({ email: 'grok@example.com', role: 'virtual_assistant', name: 'GrokBot' });
    await runDToolsSync(db, { trigger: 'manual' });
    const admin = await loggedIn('admin@example.com');
    const { token } = (await admin.post('/api/admin/tokens').send({ name: 'GrokBot', userId: bot.id, scopes: ['crm:read', 'crm:write'] })).body;
    const call = (name: string, body: object) => request(app).post(`/api/agent/tools/${name}`).set('Authorization', `Bearer ${token}`).send(body);
    const found = await call('crm_search_customers', { query: 'smith' });
    expect(found.body.result[0].name).toBe('Smith Residence');
    const lead = await call('crm_create_lead', { customerId: found.body.result[0].id, title: 'Service call' });
    expect(lead.status).toBe(200);
    expect((await call('crm_move_lead', { leadId: lead.body.result.id, stage: 'proposal' })).body.result.stage).toBe('proposal');
    expect((await call('crm_list_leads', {})).body.result).toHaveLength(1);
    const detail = await call('crm_get_customer', { customerId: found.body.result[0].id });
    expect(detail.body.result.timeline.map((e: { title: string }) => e.title)).toContain('Service call: Lead → Proposal');
  });
});

describe('scheduled jobs', () => {
  it('every registered job has a Vercel cron with the same schedule', async () => {
    const { listJobs } = await import('../../server/platform/jobs');
    const { readFileSync } = await import('node:fs');
    const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync('vercel.json', 'utf8')).crons;
    for (const job of listJobs()) {
      expect(crons, job.name).toContainEqual({ path: `/api/jobs/${job.name}`, schedule: job.schedule });
    }
    expect(crons).toHaveLength(listJobs().length);
  });
});
