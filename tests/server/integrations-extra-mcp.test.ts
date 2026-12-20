import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { calendarBookings, googleCalendarConnection, smsEvents } from '@shared/schema';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const when = (hour: number) => new Date(Date.UTC(2026, 11, 14, hour));
const range = { start: when(13).toISOString(), end: when(21).toISOString() };

async function fixture() {
  const owner = await createUser({ email: 'admin@example.com', role: 'admin' });
  const admin = await loggedIn('admin@example.com');
  const token = async (scope: string) => (await admin.post('/api/admin/tokens')
    .send({ name: 'Calendar ' + scope, userId: owner.id, scopes: [scope] }).expect(201)).body.token;
  const reader = await token('crm:read');
  const denied = await token('core:read');
  const call = (name: string, args: object, key = reader) =>
    request(app).post('/api/agent/tools/calendar_' + name).set('Authorization', 'Bearer ' + key).send(args);
  const [held] = await db.insert(calendarBookings).values({
    title: 'Private appointment', description: 'Private contact 2155550100', location: 'Private home',
    eventType: 'project', startsAt: when(14), endsAt: when(16), status: 'held', calendarId: 'private@example.com', lastError: 'Private error',
  }).returning();
  return { call, denied, reader, held: held! };
}

describe('Read-only calendar tools', () => {
  beforeEach(async () => { await resetDb(); });

  it('lists local booking metadata, masks conflict details and ignores only an exact local booking', async () => {
    const { call, denied, reader, held } = await fixture();
    const res = await call('list_bookings', { from: range.start, to: range.end, status: 'held' }).expect(200);
    expect(res.body.result.items).toMatchObject([{ id: held.id, status: 'held', eventType: 'project' }]);
    expect(JSON.stringify(res.body)).not.toMatch(/private|215555|description|calendarId|lastError/i);
    expect((await call('list_bookings', { bookingId: held.id }).expect(200)).body.result.items).toEqual(res.body.result.items);
    const check = await call('check_slot', { ...range, title: 'Install (Theater) - Client', eventType: 'project', hasConference: true }).expect(200);
    expect(check.body.result.slot.conflicts).toMatchObject([{ title: 'Busy', calendarId: null }]);
    expect(check.body.result.rules.errors).toContainEqual(expect.objectContaining({ code: 'no_meet_on_site' }));
    expect(JSON.stringify(check.body)).not.toMatch(/private|215555/i);
    expect((await call('check_slot', { ...range, ignoreBookingId: held.id }).expect(200)).body.result.slot.free).toBe(true);
    await call('check_slot', { ...range, ignoreBookingId: randomUUID() }).expect(404);
    await call('list_bookings', {}).expect(400);
    await call('availability', { ...range, includeDetails: true }).expect(400);
    for (const tool of ['check_slot', 'availability', 'list_bookings']) await call(tool, {}, denied).expect(403);
    await request(app).get('/api/admin/integrations').set('Authorization', 'Bearer ' + reader).expect(403);
    expect(await db.select().from(calendarBookings)).toEqual([held]);
  });

  it('merges overlapping busy intervals, filters short gaps and withholds openings for incomplete reads', async () => {
    const { call } = await fixture();
    await db.insert(smsEvents).values([
      { rawTitle: 'Private call', eventStart: when(15), eventEnd: when(17) },
      { rawTitle: 'Private meeting', eventStart: when(17), eventEnd: when(18) },
    ]);
    const result = (await call('availability', range).expect(200)).body.result;
    expect(result).toMatchObject({ source: 'protech_os', googleVerified: false, openings: [
      { start: range.start, end: when(14).toISOString() }, { start: when(18).toISOString(), end: range.end },
    ] });
    expect(JSON.stringify(result)).not.toMatch(/private/i);
    expect((await call('availability', { ...range, minMinutes: 90 }).expect(200)).body.result.openings).toEqual(result.openings.slice(1));
    await call('availability', { ...range, end: range.start }).expect(400);
    await call('availability', { ...range, end: '2027-02-01T15:00:00Z' }).expect(400);
    await db.insert(googleCalendarConnection).values({ id: 'default', googleEmail: 'private@example.com', calendarIds: [], sealedTokens: 'never-read' });
    const incomplete = (await call('availability', range).expect(200)).body.result;
    expect(incomplete).toMatchObject({ complete: false, googleVerified: false, openings: [] });
    expect(JSON.stringify(incomplete)).not.toMatch(/private|never-read/);
  });
});
