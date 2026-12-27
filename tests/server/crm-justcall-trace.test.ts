import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiTokens, customers, integrationEvents, matchReviews, salesInquiries, timelineEvents } from '@shared/schema';
import { loadPrincipal } from '../../server/access/permissions';
import { handleJustCall } from '../../server/integrations/justcall';
import { sha256 } from '../../server/lib/crypto';
import { visibleTools } from '../../server/platform/mcp';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { listTools } from './projects/bot-tools';

const name = 'crm_justcall_trace';
const date = '2026-12-22T14:04:00.000Z';
const receipt = 'justcall:call:CA_1';
let admin: string, reader: string;
async function token(userId: string, scope: string) {
  const key = 'ptos_' + (randomUUID() + randomUUID()).replaceAll('-', '');
  await db.insert(apiTokens).values({ name: 'Trace fixture', tokenHash: sha256(key), tokenPrefix: key.slice(0, 12),
    userId, scopes: [scope] });
  return key;
}
const send = (key: string, body: object) => request(app).post('/api/agent/tools/' + name)
  .set('Authorization', 'Bearer ' + key).send(body);
const trace = async (sourceId: string, key = reader) => (await send(key, { sourceId }).expect(200)).body.result;
const voicemail = (sid = 'CA_1', id = '00571', datetime = date) => handleJustCall(db, {
  type: 'call.voicemail', data: { call_sid: sid, id, contact_number: '6105550199', contact_name: 'Private caller', datetime,
    call_info: { direction: 'Incoming', type: 'voicemail', voicemail_transcription: 'Private message',
      recording: 'https://recordings.justcall.io/private.mp3' } },
});
const records = async () => Promise.all([
  db.select().from(integrationEvents).orderBy(integrationEvents.id), db.select().from(matchReviews),
  db.select().from(timelineEvents).orderBy(timelineEvents.id), db.select().from(salesInquiries).orderBy(salesInquiries.id),
]);

beforeEach(async () => {
  await resetDb();
  admin = (await createUser({ role: 'admin', email: 'trace@example.com' })).id;
  reader = await token(admin, 'crm:read');
});
afterEach(() => vi.restoreAllMocks());

it('traces one held call through later attachment without exposing the other call in its phone group or changing records', async () => {
  await voicemail();
  await voicemail('CA_10', '005710', '2026-12-23T20:00:00Z');
  const [claims, reviews] = await records();
  const initial = { status: 'held', receiptAt: claims.find(r => r.externalId === 'call:CA_1')!.createdAt.toISOString(),
    timeline: null, inquiry: null };
  expect(reviews).toHaveLength(1);
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No provider access'));
  expect(await trace('CA_1')).toEqual(initial);
  expect(await trace('00571')).toEqual(initial);
  expect(await records()).toEqual([claims, reviews, [], []]);
  for (const key of ['CA_', 'ca_1', '571', '6105550199']) expect(await trace(key)).toEqual({ status: 'not_found' });
  const [client] = await db.insert(customers).values({ displayName: 'Private household' }).returning();
  const manager = await loggedIn('trace@example.com');
  await manager.post('/api/crm/reviews/' + reviews[0]!.id + '/resolve').send({ customerId: client!.id }).expect(200);
  const before = await records();
  expect(before[0].every(c => c.status === 'review')).toBe(true);
  expect(before[2]).toHaveLength(2);
  const eventId = before[2].find(e => e.sourceRef === receipt)!.id;
  const expected = { ...initial, status: 'filed', timeline: { eventId, customerId: client!.id, recordedAt: date } };
  expect(await trace('00571')).toEqual(expected);
  const result = await request(app).post('/mcp').set('Authorization', 'Bearer ' + reader)
    .set('Accept', 'application/json, text/event-stream').send({ jsonrpc: '2.0', id: 1,
      method: 'tools/call', params: { name, arguments: { sourceId: 'CA_1' } } }).expect(200);
  expect(JSON.parse(result.body.result.content[0].text)).toEqual(expected);
  expect(await records()).toEqual(before);
  expect(network).not.toHaveBeenCalled();
});

it('distinguishes exact provider intake from a staff submission, another channel, and conflicting or hidden clients', async () => {
  const [client, other] = await db.insert(customers).values([
    { displayName: 'Hidden fixture', phone: '6105550199' }, { displayName: 'Other fixture' },
  ]).returning();
  await voicemail();
  const base = { sourceId: 'CA_1', state: 'review', receivedAt: new Date(date), reason: 'Private', facts: { name: 'Private' } } as const;
  await db.insert(salesInquiries).values([
    { ...base, origin: 'staff', channel: 'missed_call', sourceKey: 'staff:missed_call:CA_1' },
    { ...base, origin: 'justcall', channel: 'text', sourceKey: 'justcall:sms:CA_1' },
  ]);
  expect(await trace('CA_1')).toMatchObject({ status: 'filed', inquiry: null });
  const [inquiry] = await db.insert(salesInquiries).values({
    ...base, origin: 'justcall', channel: 'missed_call', sourceKey: receipt, customerId: client!.id,
  }).returning();
  expect((await trace('00571')).inquiry).toEqual({ inquiryId: inquiry!.id, receivedAt: date, state: 'review' });
  await db.update(salesInquiries).set({ customerId: other!.id }).where(eq(salesInquiries.id, inquiry!.id));
  expect(await trace('00571')).toEqual({ status: 'ambiguous' });
  await db.update(salesInquiries).set({ customerId: client!.id }).where(eq(salesInquiries.id, inquiry!.id));
  await db.update(customers).set({ removedAt: new Date() }).where(eq(customers.id, client!.id));
  expect(await trace('CA_1')).toEqual({ status: 'not_found' });
  await db.update(customers).set({ removedAt: null, mergedIntoId: other!.id }).where(eq(customers.id, client!.id));
  expect(await trace('00571')).toEqual({ status: 'not_found' });
});

it('rejects numeric aliases shared by calls, duplicate reviews and unclaimed records', async () => {
  await voicemail();
  await voicemail('00571', '00571');
  expect(await trace('00571')).toEqual({ status: 'ambiguous' });
  const [row] = await db.select().from(matchReviews);
  await db.insert(matchReviews).values({ source: 'import:justcall', sourceRef: 'phone:other',
    reason: 'no_match', label: 'Hidden', payload: row!.payload });
  expect(await trace('CA_1')).toEqual({ status: 'ambiguous' });
  await db.delete(integrationEvents);
  await db.insert(integrationEvents).values([
    { integration: 'justcall', kind: 'text', status: 'filed', externalId: 'call:CA_1', summary: 'Private' },
    { integration: 'other', kind: 'call', status: 'filed', externalId: 'call:CA_1', summary: 'Private' },
  ]);
  expect(await trace('CA_1')).toEqual({ status: 'not_found' });
});

it('does not infer an active hold from a stale receipt or a neighboring call with a similar ID', async () => {
  await voicemail();
  await voicemail('CA_10', '005710');
  const [review] = await db.select().from(matchReviews);
  const { events } = review!.payload as { events: Array<{ sourceRef: string }> };
  await db.update(matchReviews).set({ payload: { events: events.filter(e => e.sourceRef !== receipt) } });
  expect((await trace('00571')).status).toBe('unconfirmed');
  expect((await trace('005710')).status).toBe('held');
});

it('enforces admin, manage level, scope, device and strict single-ID boundaries on discovery and invocation', async () => {
  const principal = (await loadPrincipal(db, admin, 'token'))!;
  const allowed = { ...principal, scopes: ['crm:read'] };
  for (const p of [{ ...allowed, via: 'device' as const }, { ...allowed, isAdmin: false },
    { ...allowed, access: { crm: 'edit' as const } }, { ...allowed, scopes: ['operations:read'] }]) {
    expect(visibleTools(p).some(t => t.name === name)).toBe(false);
  }
  const pm = await createUser({ role: 'project_manager', email: 'manager@example.com' });
  for (const key of [await token(pm.id, 'crm:write'), await token(admin, 'core:read')]) {
    expect((await listTools(key)).some(t => t.name === name)).toBe(false);
    await send(key, { sourceId: 'CA_1' }).expect(403);
  }
  expect((await listTools(reader)).some(t => t.name === name)).toBe(true);
  for (const sourceId of ['', 'a'.repeat(161), ' CA_1', 'call:CA_1', 'CA_1%', 571, ['CA_1']]) {
    await send(reader, { sourceId }).expect(400);
  }
  await send(reader, { sourceId: 'CA_1', includePayload: true }).expect(400);
  await voicemail();
  await db.update(matchReviews).set({ status: 'dismissed' });
  expect((await trace('CA_1')).status).toBe('held');
  expect((await trace('CA_1', await token(admin, 'crm:write'))).status).toBe('dismissed');
});
