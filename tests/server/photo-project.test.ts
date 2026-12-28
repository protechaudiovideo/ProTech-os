import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { auditLog, contacts, customers, photos, projects, properties, timelineEvents } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const search = '/api/photos/project-matches';
const create = '/api/photos/project-client';
const locate = '/api/photos/project-address';
const site = { address1: '15 Park Lane', city: 'Doylestown', state: 'PA', postalCode: '18901' };
const client = { ...site, displayName: 'Riley Black', requestId: randomUUID() };

beforeEach(resetDb);
afterEach(() => { vi.restoreAllMocks(); });

async function login(role = 'project_manager') {
  const email = role + '@example.com';
  const user = await createUser({ email, role });
  return { user, session: await loggedIn(email) };
}

describe('Photos consultation project', () => {
  it('finds visible client aliases, contacts, secondary emails and normalized sites, independently of the folder list', async () => {
    const { session } = await login();
    const [owner] = await db.insert(customers).values({
      displayName: 'O’Neil, María', firstName: 'Mary', lastName: 'Jones', companyName: 'Evergreen',
      secondaryEmail: 'Office@example.com', notes: 'Private', source: 'lead',
    }).returning();
    const id = owner!.id;
    await db.insert(customers).values([{ displayName: 'Evergreen', mergedIntoId: id }, { displayName: 'Evergreen', removedAt: new Date() }]);
    // Match previews sort by creation time then UUID. Avoid a random tie in this batch.
    await db.insert(properties).values([
      { customerId: id, address1: '12 Oak St', createdAt: new Date('2026-01-01') },
      { customerId: id, ...site, createdAt: new Date('2026-01-02') },
    ]);
    await db.insert(contacts).values({ customerId: id, name: 'William Jones', mobile: '+1 215-555-0088', email: 'will@example.com' });
    await session.post(search).send({}).expect(200, { matches: [], canCreate: true });
    for (const [field, value, reason] of [
      ['displayName', 'Maria Oneil', 'name'], ['displayName', 'Mary Jones', 'name'],
      ['displayName', 'William Jones', 'name'], ['displayName', 'Evergreen', 'name'],
      ['phone', '2155550088', 'phone'], ['email', 'WILL@example.com', 'email'], ['email', 'office@example.com', 'email'],
      ['address1', '15 Park Ln.', 'address'],
    ] as const) {
      const result = await session.post(search).send({ [field]: value }).expect(200);
      expect(result.body.matches).toEqual([{
        id, displayName: owner!.displayName, reason, blocking: true,
        address: field === 'address1' ? '15 Park Lane, Doylestown, PA 18901' : '12 Oak St',
      }]);
      const duplicate = await session.post(create).send({ ...client, address1: '2 Oak Road', [field]: value, reviewedIds: [id] }).expect(409);
      expect(duplicate.body.code).toBe('duplicate_client');
    }
    expect((await session.get('/api/photos/projects/customer-' + id).expect(200)).body.address).toBeNull();
    expect(await db.select().from(customers)).toHaveLength(3);
  });

  it('requires review of ambiguous matches and rechecks the latest matches at save time', async () => {
    const { session } = await login();
    const [similar] = await db.insert(customers).values({ displayName: 'R. Black' }).returning();
    const found = await session.post(search).send({ displayName: client.displayName }).expect(200);
    expect(found.body.matches).toMatchObject([{ id: similar!.id, blocking: false, reason: 'similar' }]);
    await session.post(create).send(client).expect(409);
    const [otherTown] = await db.insert(customers).values({ displayName: 'Another Person' }).returning();
    await db.insert(properties).values({ customerId: otherTown!.id, ...site, city: 'Other', postalCode: '12000' });
    const stale = await session.post(create).send({ ...client, reviewedIds: [similar!.id] }).expect(409);
    expect(stale.body.code).toBe('review_matches');
    await session.post(create).send({ ...client, reviewedIds: [similar!.id, otherTown!.id] }).expect(201);
  });

  it('creates one client, address, timeline and audit under concurrent requests and retries, with no job or photo', async () => {
    const { user, session } = await login();
    const results = await Promise.all([session.post(create).send(client), session.post(create).send({
      ...client, requestId: randomUUID(), displayName: 'Black, Riley', address1: '15 Park Ln',
    })]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const created = results.find(r => r.status === 201)!.body;
    await session.post(create).send(client).expect(409);
    expect(await db.select().from(customers)).toMatchObject([{ id: created.id, displayName: created.displayName, createdById: user.id }]);
    const sites = await db.select().from(properties);
    expect(sites).toMatchObject([{ customerId: created.id, isBilling: false }]);
    expect(await db.select().from(projects)).toHaveLength(0);
    expect(await db.select().from(photos)).toHaveLength(0);
    expect(await db.select().from(timelineEvents).where(eq(timelineEvents.customerId, created.id))).toHaveLength(1);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'customer.created'))).toMatchObject([{ actorUserId: user.id, entityId: created.id }]);
    const address = sites[0]!.address1 + ', Doylestown, PA 18901';
    const folder = await session.get('/api/photos/projects/customer-' + created.id).expect(200);
    expect(folder.body).toMatchObject({ address, count: 0, customerId: created.id, jobId: null });
    expect((await session.get('/api/photos/import-site').query({ customerId: created.id }).expect(200)).body.address).toBe(address);
  });

  it('requires capture permission for lookup and Clients edit access for creation, including tool scopes', async () => {
    const admin = await login('admin');
    const tech = await login('technician');
    const pm = await login();
    const viewer = await login('virtual_assistant');
    await request(app).post(search).send({}).expect(401);
    await viewer.session.post(search).send({}).expect(403);
    await viewer.session.post(create).send(client).expect(403);
    await tech.session.post(search).send({}).expect(200, { matches: [], canCreate: false });
    await tech.session.post(create).send(client).expect(403);
    for (const fields of [{ displayName: '' }, { requestId: undefined }, { address1: ' ' }, { address1: '40.333, -75.999' },
      { userId: pm.user.id }, { email: 'broken' }, { reviewedIds: ['invalid'] }]) {
      await pm.session.post(create).send({ ...client, ...fields }).expect(400);
    }
    for (const extra of [[], ['crm:read'], ['crm:write']]) {
      const token = (await admin.session.post('/api/admin/tokens').send({
        name: 'Photo consultation ' + extra.join(), userId: pm.user.id, scopes: ['photos:write', ...extra],
      }).expect(201)).body.token;
      const auth = 'Bearer ' + token;
      await request(app).post(locate).set('Authorization', auth).send({ lat: 0, lng: 0 }).expect(403);
      const tools = (await request(app).get('/api/agent/tools').set('Authorization', auth).expect(200)).body;
      const write = extra.includes('crm:write');
      const read = !!extra.length;
      expect(tools.some((t: { name: string }) => t.name === 'photos_project_matches')).toBe(read);
      expect(tools.some((t: { name: string }) => t.name === 'photos_project_client')).toBe(write);
      const call = (name: string, body: object) => request(app).post('/api/agent/tools/photos_project_' + name)
        .set('Authorization', auth).send(body);
      const result = await call('matches', site).expect(read ? 200 : 403);
      if (read) expect(result.body.result).toMatchObject({ matches: [], canCreate: write });
      const created = await call('client', { ...client, displayName: 'Acme' }).expect(write ? 200 : 403);
      if (write) {
        expect(created.body.result).toEqual({ id: client.requestId, displayName: 'Acme' });
        await call('client', { ...client, displayName: 'Acme' }).expect(409);
        await call('matches', { ...site, private: true }).expect(400);
      }
    }
  });

  it('accepts only valid session locations for capture and sends rounded coordinates without client data', async () => {
    const { session } = await login();
    const viewer = await login('virtual_assistant');
    const lookup = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      address: { house_number: '15', road: 'Park Lane', town: 'Doylestown', postcode: '18901', 'ISO3166-2-lvl4': 'US-PA' },
    }));
    const pin = { lat: 40.3654321, lng: -75.321096 };
    await request(app).post(locate).send(pin).expect(401);
    await viewer.session.post(locate).send(pin).expect(403);
    for (const coords of [{ lat: 0, lng: 0 }, { lat: 91, lng: 120 }, { ...pin, lng: -190 }, { ...pin, client: 'unsafe' }]) {
      await session.post(locate).send(coords).expect(400);
    }
    expect(lookup).not.toHaveBeenCalled();
    await session.post(locate).send(pin).expect('Cache-Control', 'private, no-store').expect(200, site);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(new URL(String(lookup.mock.calls[0]![0])).searchParams)).toEqual({
      lat: '40.3654', lon: '-75.3211', format: 'json', addressdetails: '1', zoom: '18',
    });
  });
});
