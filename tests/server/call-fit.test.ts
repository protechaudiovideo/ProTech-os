import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiTokens, auditLog, customers, leads, notifications, salesInquiries } from '@shared/schema';
import { easternDate, type TodayCardItem } from '@shared/today';
import { suggestedFit } from '../../server/crm/call-fit';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const base = {
  title: 'Whole-home audio', source: null, notes: null, stage: 'lead', reminders: [], lastOutcome: null,
};
describe('suggested fit', () => {
  it.each([
    [null, 'unknown'], [0, 'unknown'], [-1, 'unknown'], [NaN, 'unknown'],
    [1_199_999, 'below'], [1_200_000, 'lower'], [1_300_000, 'lower'], [1_300_001, 'middle'],
    [1_999_999, 'middle'], [2_000_000, 'target'], [4_000_000, 'target'],
  ] as const)('uses the saved project estimate at %s cents', (value, kind) => {
    const fit = suggestedFit({ ...base, notes: '$999,999 house, $425 TV. Paid $30,000 on another job.' }, value, false, []);
    expect(fit.kind).toBe(kind);
    expect(fit.detail).not.toMatch(/999,999|425|30,000/);
    if (kind === 'unknown') expect(fit.detail).not.toContain('$');
  });
  it.each(['Mount a TV', 'TV mounting', 'TV wall mount only', 'Standalone TV mounting', 'Just mount my 65-inch TV',
    'I need my TV mounted.', 'Please wall-mount a television', 'Can you mount a TV on the wall?'])(
    'matches a complete standalone request %s', title => {
      expect(suggestedFit({ ...base, title }, null, false, []).kind).toBe('tv');
    });
  it.each(['TV', 'TV mounting and speakers', 'TV mounting with outdoor lighting', 'Not just TV mounting',
    'TV wall mounting, scope TBD', 'TV mounting + network', 'I might need to mount my TV', 'TV and mount'])(
    'does not assume standalone from %s', title => {
      expect(suggestedFit({ ...base, title }, null, false, []).kind).toBe('unknown');
    });
  it.each(['Service', 'Warranty', 'Approved extras', 'Change order', 'Relationship exception', 'Repeat customer',
    'Repair', 'Existing job'])('preserves %s outside new business', source => {
      expect(suggestedFit({ ...base, source, title: 'TV mounting' }, 100_000, false, []).kind).toBe('exception');
    });
  it('keeps routine call status separate from scope evidence', () => {
    const row = { ...base, title: 'TV mounting', reminders: [{ note: 'No answer' }] };
    expect(suggestedFit(row, null, false, []).kind).toBe('tv');
    expect(suggestedFit({ ...row, source: 'New construction' }, null, false, []).kind).toBe('unknown');
  });
  it('preserves wider scope across notes, promises and attached evidence', () => {
    const row = { ...base, title: 'TV mounting' };
    const message = { work: null, message: 'TV mounting', service: false, plans: false, place: '' };
    expect(suggestedFit({ ...row, notes: 'Lighting controls' }, null, false, []).kind).toBe('unknown');
    expect(suggestedFit({ ...row, reminders: [{ note: 'Add two speakers' }] }, null, false, []).kind).toBe('unknown');
    expect(suggestedFit(row, null, false, [message, { ...message, work: 'Networking' }]).kind).toBe('unknown');
    expect(suggestedFit(row, null, false, [{ ...message, plans: true }]).kind).toBe('unknown');
    expect(suggestedFit(row, null, false, [{ ...message, service: true }]).kind).toBe('exception');
    expect(suggestedFit(row, null, true, []).kind).toBe('exception');
    expect(suggestedFit({ ...row, stage: 'site_consultation' }, null, false, []).kind).toBe('exception');
  });
});

describe('owner-only call suggestions and receipts', () => {
  let ownerId: string;
  let owner: Awaited<ReturnType<typeof loggedIn>>;
  beforeEach(async () => {
    await resetDb();
    const user = await createUser({ role: 'admin', email: 'owner@calls.test' });
    ownerId = user.id;
    owner = await loggedIn(user.email);
  });
  afterEach(() => vi.unstubAllEnvs());

  const add = async (title: string, estimatedValueCents: number | null, more = {}) =>
    (await owner.post('/api/crm/leads').send({
      newCustomer: { displayName: 'Synthetic lead' }, title, estimatedValueCents, ...more,
    }).expect(201)).body as typeof leads.$inferSelect;
  const queue = async () => (await owner.get('/api/crm/calls').expect(200)).body.items as TodayCardItem[];
  const current = async (id: string) => (await queue()).find(item => item.id === id)!.call!;
  const save = async (id: string, outcome: string) => {
    const body = { expectedVersion: (await current(id)).version, requestId: randomUUID(), outcome };
    const url = '/api/crm/leads/' + id + '/call';
    const result = await owner.post(url).send(body).expect(200);
    expect(result.body.fit).toBeUndefined();
    expect((await owner.post(url).send(body).expect(200)).body.replayed).toBe(true);
    return body.requestId;
  };
  const token = async (userId: string, scopes: string[]) => {
    const key = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await db.insert(apiTokens).values({ name: 'Fixture', tokenPrefix: key.slice(0,12), tokenHash: sha256(key), userId, scopes });
    return 'Bearer ' + key;
  };
  const tool = (key: string, name: string, args = {}) =>
    request(app).post('/api/agent/tools/' + name).set('Authorization', key).send(args);

  it('keeps every lead and prioritizes promises and richer scope ahead of the target tiebreak', async () => {
    const small = await add('Outdoor speakers', 400_000);
    const unknown = await add('Living room', null, { notes: 'House costs $888,888' });
    const target = await add('Audio', 2_000_000);
    const wider = await add('New home lighting and audio', null);
    const due = await add('TV mounting', null, { followUp: { dueOn: easternDate() } });
    const all = await queue();
    expect(all.map(r => r.id)).toEqual([due.id, wider.id, target.id, small.id, unknown.id]);
    expect(all.map(r => r.call!.fit?.kind)).toEqual(['tv', 'unknown', 'target', 'below', 'unknown']);
    expect(all[0].call!.allowedOutcomes).toEqual(all[2].call!.allowedOutcomes);
    expect(all[2].call!.fit?.detail).toContain('$20,000');
    expect(all[3].call!.fit?.detail).toContain('$12,000–$13,000');
    expect(await db.select().from(notifications)).toHaveLength(0);
    expect((await db.select().from(leads)).every(row => row.status === 'open')).toBe(true);
  });

  it('checks attached messages and established clients without adding private evidence to the queue', async () => {
    const lead = await add('Website inquiry', null, { notes: 'Riverton NJ' });
    const original = { channel: 'website' as const, origin: 'staff' as const, receivedAt: new Date(), state: 'lead' as const,
      leadId: lead.id, customerId: lead.customerId, reason: 'Fixture', sourceId: randomUUID(), sourceKey: randomUUID() };
    await db.insert(salesInquiries).values({ ...original, facts: { city: 'Riverton', state: 'NJ', message: 'Just mount a TV' } });
    const prior = await current(lead.id);
    expect(prior.fit?.kind).toBe('tv');
    await db.insert(salesInquiries).values({ ...original, sourceId: randomUUID(), sourceKey: randomUUID(),
      facts: { message: 'We also need a network installation. Private message.' } });
    const latest = await current(lead.id);
    expect(latest.fit?.kind).toBe('unknown');
    expect(JSON.stringify(latest)).not.toContain('Private message');
    await owner.post('/api/crm/leads/' + lead.id + '/call')
      .send({ expectedVersion: prior.version, requestId: randomUUID(), outcome: 'pass' }).expect(409);
    await db.update(customers).set({ source: 'import' }).where(eq(customers.id, lead.customerId!));
    await db.update(leads).set({ estimatedValueCents: 100_000 }).where(eq(leads.id, lead.id));
    expect((await current(lead.id)).fit?.kind).toBe('exception');
  });

  it('limits price cues to owner sessions and scoped owner reads, and keeps decisions human', async () => {
    const other = await createUser({ role: 'admin', email: 'other@calls.test' });
    const pm = await createUser({ role: 'project_manager', email: 'pm@calls.test' });
    const lead = await add('Conference room', 2_678_900, { ownerUserId: pm.id });
    expect((await current(lead.id)).fit).toBeUndefined();
    vi.stubEnv('PROTECH_OWNER_USER_ID', ownerId);
    const ownerToken = await token(ownerId, ['crm:write','core:read']);
    const read = (await tool(ownerToken,'crm_calls').expect(200)).body.result.items[0].call;
    expect(read.fit.detail).toContain('$26,789');
    expect(read.allowedOutcomes).not.toContain('pass');
    const cards = { cards: ['calls-to-make'] };
    expect((await tool(ownerToken,'core_today', cards).expect(200)).body.result.cards[0].items[0].call.fit).toEqual(read.fit);
    await tool(await token(ownerId, ['core:read']), 'crm_calls').expect(403);
    for (const actor of [other, pm]) {
      const staff = await loggedIn(actor.email);
      const key = await token(actor.id, ['crm:read','core:read']);
      const responses = [(await staff.get('/api/crm/calls').expect(200)).body,
        (await tool(key,'crm_calls').expect(200)).body.result,
        (await tool(key,'core_today', cards).expect(200)).body.result.cards[0]];
      for (const page of responses) {
        expect(page.items[0].id).toBe(lead.id);
        expect(JSON.stringify(page)).not.toMatch(/"fit"|26,789|2678900|20,000|target|usual range/);
      }
    }
    await tool(ownerToken, 'crm_record_call', { leadId: lead.id, expectedVersion: read.version,
      requestId: randomUUID(), outcome: 'no_answer', fit: 'below' }).expect(400);
    await tool(ownerToken, 'crm_record_call', { leadId: lead.id, expectedVersion: read.version,
      requestId: randomUUID(), outcome: 'pass' }).expect(400);
    await db.update(leads).set({ estimatedValueCents: 100_000 }).where(eq(leads.id, lead.id));
    await owner.post('/api/crm/leads/' + lead.id + '/call')
      .send({ expectedVersion: read.version, requestId: randomUUID(), outcome: 'pass' }).expect(409);
  });

  it('compares saved suggestions only with signed-in owner bookings and passes, once per real receipt', async () => {
    const passed = await add('Private project', 3_452_700);
    const booked = await add('TV wall mount', null);
    const unanswered = await add('Follow up', 1_250_000);
    const legacy = await add('Historic project', null);
    const bot = await add('Bot booking', 1_500_000);
    await save(passed.id, 'pass');
    await save(booked.id, 'booked');
    await save(unanswered.id, 'no_answer');
    const old = await save(legacy.id, 'pass');
    const botKey = await token(ownerId, ['crm:write', 'proposals:write']);
    const botVersion = (await tool(botKey, 'crm_calls', { leadId: bot.id }).expect(200)).body.result.items[0].call.version;
    await tool(botKey, 'crm_record_call', {
      leadId: bot.id, expectedVersion: botVersion, requestId: randomUUID(), outcome: 'booked',
    }).expect(200);
    const logs = await db.select().from(auditLog).where(eq(auditLog.action, 'lead.call_recorded'));
    expect(logs).toHaveLength(5);
    expect(logs.find(row => row.entityId === passed.id)?.after).toMatchObject({ fit: 'target' });
    expect(JSON.stringify(logs)).not.toMatch(/Private project|34,527|3452700|usual range/);
    await db.execute(sql`update core.audit_log set after=after-'fit' where after->>'requestId'=${old}`);
    expect(logs.find(row => row.entityId === bot.id)?.actorKind).toBe('bot');
    await db.update(leads).set({ estimatedValueCents: 1_000 }).where(eq(leads.id, passed.id));
    const expected = [
      { label: 'Estimate meets target', booked: 0, passed: 1 },
      { label: 'Looks like TV mounting only', booked: 1, passed: 0 },
      { label: 'No saved suggestion', booked: 0, passed: 1 },
    ];
    const review = (await owner.get('/api/today/operations').expect(200)).body;
    expect(review.callFit).toEqual(expected);
    expect((await owner.get('/api/today/operations?period=previous').expect(200)).body.callFit).toEqual([]);
    const scopes = ['core','projects','crm','proposals','balances','purchasing','missioncontrol','inventory'].map(m => m + ':read');
    const result = (await tool(await token(ownerId,scopes), 'core_operations_review').expect(200)).body.result;
    expect(result.callFit).toEqual(expected);
  });
});
